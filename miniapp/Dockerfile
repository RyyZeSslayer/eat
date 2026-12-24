FROM node:20-alpine AS build
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# Vite встраивает VITE_* на этапе сборки
ARG VITE_API_URL=/api
ARG VITE_DEV_MAX_USER_ID=
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_DEV_MAX_USER_ID=$VITE_DEV_MAX_USER_ID

RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
