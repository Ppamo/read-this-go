FROM python:3.13-slim-bookworm

ENV PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir "piper-tts[http]==1.9.2" \
 && useradd --create-home piper \
 && mkdir /voices

# Voices are baked in, so the container needs no internet access at runtime.
RUN python -m piper_tts.download_voices --data-dir /voices \
      es_MX-claude-high en_US-amy-medium

COPY start.py serve.py /
USER piper
WORKDIR /home/piper
EXPOSE 5000
CMD ["python", "/start.py"]
