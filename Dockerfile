# Voices to include: https://huggingface.co/rhasspy/piper-voices
ARG VOICES="es_MX-claude-high en_US-amy-medium"

FROM debian:trixie-slim AS downloads
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl
ARG TARGETARCH
ARG ONNX_VERSION=1.31.0
RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) arch=aarch64 sum=c5b8b3cca31f3d643a3b313b8f42e2d0f16a4fcefd02cda343d97bd5306afaab ;; \
      amd64) arch=x64 sum=cc5c72baf5ae5c8238a6841f0897227be2d02826b9cf98eaf02fdefaeeb03a57 ;; \
    esac; \
    name="onnxruntime-linux-$arch-$ONNX_VERSION"; \
    curl -fsSLo /tmp/onnx.tgz "https://github.com/microsoft/onnxruntime/releases/download/v$ONNX_VERSION/$name.tgz"; \
    echo "$sum  /tmp/onnx.tgz" | sha256sum -c; \
    tar -xzf /tmp/onnx.tgz -C /tmp; \
    cp -L "/tmp/$name/lib/libonnxruntime.so" /libonnxruntime.so
ARG VOICES
ARG VOICES_REVISION=6f75de497640247e030d7607ac2a5fe335b6f8e9
# es_MX-claude-high is stored at es/es_MX/claude/high/es_MX-claude-high.onnx
RUN set -eu; mkdir /voices; cd /voices; \
    for voice in $VOICES; do \
      language="${voice%%-*}"; quality="${voice##*-}"; \
      name="${voice#*-}"; name="${name%-*}"; \
      url="https://huggingface.co/rhasspy/piper-voices/resolve/$VOICES_REVISION/${language%%_*}/$language/$name/$quality/$voice.onnx"; \
      curl -fsSLO "$url" -fsSLO "$url.json"; \
    done

# The same espeak-ng commit and options as Piper 1.9.2, for identical phonemes.
FROM golang:1.27-trixie AS espeak
RUN apt-get update && apt-get install -y --no-install-recommends cmake
ARG ESPEAK_COMMIT=724808c5a83f9ef95fdd0db886ba7ba537ff224a
RUN git init -q /src && cd /src \
 && git fetch -q --depth 1 https://github.com/espeak-ng/espeak-ng.git "$ESPEAK_COMMIT" \
 && git checkout -q FETCH_HEAD \
 && cmake -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr -DBUILD_SHARED_LIBS=OFF \
      -DUSE_ASYNC=OFF -DUSE_MBROLA=OFF -DUSE_LIBSONIC=OFF -DUSE_LIBPCAUDIO=OFF \
      -DUSE_KLATT=OFF -DUSE_SPEECHPLAYER=OFF -DEXTRA_cmn=ON -DEXTRA_ru=ON \
 && cmake --build build -j4 \
 && cmake --install build \
 && cp "$(find build -name libucd.a)" /usr/lib/

FROM espeak AS build
# Without the shared library, LAME is linked into the program.
RUN apt-get update && apt-get install -y --no-install-recommends libmp3lame-dev \
 && rm /usr/lib/*/libmp3lame.so
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY --from=downloads /voices /voices
COPY . .
RUN go vet ./... && go test ./... && go build -trimpath -ldflags="-s -w" -o /read-this-go .

FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=downloads /libonnxruntime.so /usr/lib/
COPY --from=downloads /voices /voices
COPY --from=espeak /usr/share/espeak-ng-data /usr/share/espeak-ng-data
COPY --from=build /read-this-go /
# By default glibc keeps a heap per thread, which doubles memory use here.
ENV MALLOC_ARENA_MAX=1
EXPOSE 5002
ENTRYPOINT ["/read-this-go"]
