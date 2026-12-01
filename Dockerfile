# 抖音云镜像部署用（零依赖 Node 服务，构建上下文为 server/ 目录）
# 抖音云固定以 /opt/application/run.sh 启动容器，入口脚本必须存在
FROM node:18-alpine
WORKDIR /opt/application
COPY mp-server.js ./
COPY package.json ./
COPY run.sh ./
RUN chmod -R 777 /opt/application/run.sh
ENV PORT=8000
EXPOSE 8000
USER root
CMD ["/opt/application/run.sh"]
