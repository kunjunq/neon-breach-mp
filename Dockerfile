# 抖音云镜像部署用（零依赖 Node 服务，构建上下文为 server/ 目录）
# 构建：docker build --platform linux/amd64 -t neon-mp:v1 .
FROM node:18-alpine
WORKDIR /opt/application
COPY mp-server.js ./
COPY package.json ./
ENV PORT=8000
EXPOSE 8000
USER root
CMD ["node", "mp-server.js"]
