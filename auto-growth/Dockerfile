FROM python:3.12-slim
WORKDIR /app
COPY app.py markov.py risk.py market.py config.json dashboard.html ./
ENV PYTHONUNBUFFERED=1
CMD ["python", "app.py"]
