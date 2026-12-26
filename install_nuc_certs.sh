#!/usr/bin/env bash
set -euo pipefail

# Проверка прав суперпользователя
if [[ $EUID -ne 0 ]]; then
   echo "Ошибка: запустите скрипт от имени root (через sudo)."
   exit 1
fi

if ! command -v openssl >/dev/null 2>&1; then
    echo "Ошибка: утилита openssl не установлена."
    exit 1
fi

# Ссылки на сертификаты НУЦ
declare -A CERTS=(
    ["russian_trusted_root_ca"]="https://gu-st.ru/content/downloads/Russian_Trusted_Root_CA.cer"
    ["russian_trusted_sub_ca"]="https://gu-st.ru/content/downloads/Russian_Trusted_Sub_CA.cer"
    ["russian_trusted_sub_ca_2024"]="https://gu-st.ru/content/downloads/Russian_Trusted_Sub_CA_2024.cer"
)

EXPECTED_ROOT_SHA256="D26D2D0231B7C39F92CC738512BA54103519E4405D68B5BD703E9788CA8ECF31"

TMP_DIR=$(mktemp -d /tmp/nuc_certs.XXXXXX)
trap 'rm -rf "$TMP_DIR"' EXIT

echo "1. Загрузка сертификатов..."
for name in "${!CERTS[@]}"; do
    url="${CERTS[$name]}"
    raw_file="$TMP_DIR/${name}.cer"
    pem_file="$TMP_DIR/${name}.crt"

    if command -v curl >/dev/null 2>&1; then
        curl -kfsSL "$url" -o "$raw_file"
    elif command -v wget >/dev/null 2>&1; then
        wget --no-check-certificate -qO "$raw_file" "$url"
    else
        echo "Ошибка: требуется утилита curl или wget."
        exit 1
    fi

    # Автоконвертация из бинарного DER в текстовый PEM (если требуется)
    if grep -q "BEGIN CERTIFICATE" "$raw_file"; then
        cp "$raw_file" "$pem_file"
    else
        openssl x509 -inform DER -in "$raw_file" -outform PEM -out "$pem_file"
    fi
done

echo "2. Криптографическая проверка подлинности и цепочки доверия..."
ACTUAL_ROOT_SHA256=$(openssl x509 -in "$TMP_DIR/russian_trusted_root_ca.crt" -noout -fingerprint -sha256 | cut -d'=' -f2 | tr -d ':' | tr '[:lower:]' '[:upper:]')
echo "  Фактический SHA-256: $ACTUAL_ROOT_SHA256"
echo "  Эталонный   SHA-256: $EXPECTED_ROOT_SHA256"

if [[ "$ACTUAL_ROOT_SHA256" != "$EXPECTED_ROOT_SHA256" ]]; then
    echo "ОШИБКА БЕЗОПАСНОСТИ: Отпечаток корневого сертификата не совпадает с эталонным! Установка прервана."
    exit 1
fi
echo "  [OK] Подлинность корневого сертификата подтверждена."

# Проверка, что выпускающие сертификаты действительно подписаны этим корневым сертификатом
for sub in "russian_trusted_sub_ca" "russian_trusted_sub_ca_2024"; do
    if ! openssl verify -CAfile "$TMP_DIR/russian_trusted_root_ca.crt" "$TMP_DIR/${sub}.crt" >/dev/null 2>&1; then
        echo "ОШИБКА БЕЗОПАСНОСТИ: Сертификат $sub не прошел проверку подписи корневым сертификатом!"
        exit 1
    fi
    echo "  [OK] Цепочка доверия подтверждена: $sub -> russian_trusted_root_ca"
done

echo "3. Установка сертификатов в системное хранилище Linux..."
if command -v update-ca-certificates >/dev/null 2>&1; then
    # Debian, Ubuntu, Astra Linux, Mint
    DEST_DIR="/usr/local/share/ca-certificates/russian-trusted"
    mkdir -p "$DEST_DIR"
    for name in "${!CERTS[@]}"; do
        install -m 0644 "$TMP_DIR/${name}.crt" "$DEST_DIR/${name}.crt"
    done
    update-ca-certificates --fresh 2>/dev/null
elif command -v update-ca-trust >/dev/null 2>&1; then
    # RHEL, CentOS, Fedora, РЕД ОС, ALT Linux
    DEST_DIR="/etc/pki/ca-trust/source/anchors"
    mkdir -p "$DEST_DIR"
    for name in "${!CERTS[@]}"; do
        install -m 0644 "$TMP_DIR/${name}.crt" "$DEST_DIR/${name}.crt"
    done
    update-ca-trust extract
else
    echo "Ошибка: не найдена утилита update-ca-certificates или update-ca-trust."
    exit 1
fi

echo "4. Проверка доверенного HTTPS-соединения..."
if command -v curl >/dev/null 2>&1; then
    if curl -sSI "https://nuc.voskhod.ru" >/dev/null 2>&1; then
        echo "  [OK] Доверие установлено: https://nuc.voskhod.ru успешно проверяется системой."
    else
        echo "  [ВНИМАНИЕ] Проверка TLS-соединения с nuc.voskhod.ru завершилась с ошибкой."
        exit 1
    fi
fi

echo "Готово! Временные файлы удалены."
