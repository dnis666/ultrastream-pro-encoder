# syntax=docker/dockerfile:1.6

# Stage 1: build libvmaf + FFmpeg from source.
#
# Why not `apt-get install ffmpeg`: Debian's apt ffmpeg ships without
# --enable-libvmaf, which is why the encoder was silently falling back to the
# perceptual estimate (see encoder/src/main.rs `libvmaf_available()`).
#
# Why not `apt-get install libvmaf-dev`: that package isn't reliably available
# on Debian bookworm arm64 (Apple Silicon CI/dev), so we build libvmaf from
# upstream tarball and link FFmpeg against it via pkg-config.
FROM debian:bookworm-slim AS ffmpeg-builder
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential pkg-config nasm yasm curl ca-certificates xz-utils \
        meson ninja-build python3 \
        libx264-dev libx265-dev libaom-dev libopus-dev \
    && rm -rf /var/lib/apt/lists/*

# libvmaf — install into /usr/local with --libdir=lib so the layout is
# predictable across amd64/arm64 (meson otherwise picks multiarch dirs).
# `-Dbuilt_in_models=true` embeds the vmaf_v0.6.1 model into libvmaf.so so we
# don't have to copy /usr/local/share/* into the runtime stage (the share dir
# isn't even created when built_in_models is on, which broke a previous build).
ARG VMAF_VERSION=2.3.1
RUN curl -fsSL "https://github.com/Netflix/vmaf/archive/refs/tags/v${VMAF_VERSION}.tar.gz" \
        | tar -xz -C /tmp \
    && cd "/tmp/vmaf-${VMAF_VERSION}/libvmaf" \
    && meson setup build \
        --buildtype release \
        --prefix=/usr/local \
        --libdir=lib \
        -Dbuilt_in_models=true \
    && ninja -C build \
    && ninja -C build install \
    && ldconfig \
    && rm -rf "/tmp/vmaf-${VMAF_VERSION}"

# FFmpeg — pkg-config finds libvmaf via PKG_CONFIG_PATH, and -L/usr/local/lib
# makes the linker pick up libvmaf.so during the final link.
ARG FFMPEG_VERSION=6.1.1
RUN curl -fsSL "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
        | tar -xJ -C /tmp \
    && cd "/tmp/ffmpeg-${FFMPEG_VERSION}" \
    && PKG_CONFIG_PATH=/usr/local/lib/pkgconfig ./configure \
        --prefix=/usr/local \
        --enable-gpl \
        --enable-libvmaf \
        --enable-libx264 \
        --enable-libx265 \
        --enable-libaom \
        --enable-libopus \
        --extra-ldflags=-L/usr/local/lib \
        --disable-doc \
        --disable-debug \
        --disable-htmlpages \
        --disable-manpages \
    && make -j"$(nproc)" \
    && make install \
    && rm -rf "/tmp/ffmpeg-${FFMPEG_VERSION}"

# Stage 2: build the encoder binary.
FROM rust:1-bookworm AS rust-builder
WORKDIR /app
COPY Cargo.toml Cargo.toml
COPY src src
RUN cargo build --release

# Stage 3: slim runtime with the rebuilt FFmpeg + libvmaf + matching codec libs.
FROM debian:bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates libx264-164 libx265-199 libaom3 libopus0 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ffmpeg-builder /usr/local/bin/ffmpeg          /usr/local/bin/ffmpeg
COPY --from=ffmpeg-builder /usr/local/bin/ffprobe         /usr/local/bin/ffprobe
COPY --from=ffmpeg-builder /usr/local/lib/libvmaf.so*     /usr/local/lib/
# Models are embedded into libvmaf.so via -Dbuilt_in_models=true, so we don't
# need to ship anything from /usr/local/share. /usr/local/lib is in Debian's
# default ld.so search path, but ldconfig still needs to run after COPY for
# libvmaf.so to be resolvable at runtime.
RUN ldconfig
COPY --from=rust-builder /app/target/release/ultrastream-encoder /usr/local/bin/ultrastream-encoder
WORKDIR /app
CMD ["ultrastream-encoder"]
