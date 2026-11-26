FROM python:3.12-slim
WORKDIR /opt/trend-monitor
COPY app.py demo.py monitor.py ./
COPY static ./static
ENV TREND_DB=/data/trend.sqlite3 PYTHONUNBUFFERED=1
EXPOSE 8765
CMD ["python", "app.py", "--host", "0.0.0.0"]
