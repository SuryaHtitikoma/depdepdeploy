# Production Dockerfile untuk INVENKRAFT (Cloud Run)
FROM node:20-alpine

WORKDIR /usr/src/app

# Salin manifest dependensi terlebih dahulu untuk caching layer Docker
COPY package*.json ./

# Install hanya dependensi produksi
RUN npm install --omit=dev

# Salin seluruh source code aplikasi
COPY . .

# Cloud Run menggunakan port 8080 secara default
ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["npm", "start"]
