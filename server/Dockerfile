FROM python:3.12-slim
WORKDIR /app
COPY app.py signup.html handicap.js ./
ENV GOLF_DATA=/data PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8787 8790
CMD ["python", "app.py"]
