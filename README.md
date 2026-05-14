# UltraStream Pro Encoder

UltraStream Pro Encoder e uma plataforma fullstack de compressao e entrega de video inspirada em pipelines de encoding como YouTube/Netflix: upload, analise content-aware, estrategia automatica, encoder Rust + FFmpeg, VMAF, ladder HLS adaptativo, armazenamento e reproducao em biblioteca estilo streaming.

Conclusao honesta:

> Compressao lossless real raramente entrega reducoes dramaticas, mas compressao visualmente sem perda pode reduzir 40% a 80% dependendo do material, codec e tempo de encode.

## Stack

- Frontend: Next.js App Router, TypeScript, TailwindCSS, player HTML5 custom com hls.js para ABR no Chrome/Edge
- Backend: Rust + Axum, REST API, upload multipart, biblioteca e streaming com `Range`
- Encoder: Rust + FFmpeg/FFprobe/libvmaf quando disponivel para compressao real
- WASM: Rust + `wasm-bindgen`/`wasm-pack` para analise client-side
- Docker: frontend, backend, encoder e wasm-builder

## Estrutura

```txt
frontend/          Next.js, player, biblioteca, ingest, benchmark e analysis
backend/           API Rust Axum
encoder/           Encoder Rust com FFmpeg, HLS ladder e VMAF
worker/            Copia legada do worker; o Docker usa encoder/
wasm/              Modulo Rust compilado para WebAssembly
storage/           Storage S3-like local para originals, compressed, jobs e metadata
docker/            Imagens auxiliares
docker-compose.yml Orquestracao completa
```

## Rodando com Docker

```bash
docker-compose up --build
```

- Frontend: http://localhost:3001
- Backend: http://localhost:8080
- Healthcheck: http://localhost:8080/health

## Rodando localmente

Requisitos: Node 20+, Rust, `wasm-pack`.

```bash
cd frontend
npm install
npm run wasm:build
npm run dev
```

Em outro terminal:

```bash
cd backend
ULTRASTREAM_STORAGE_DIR=../storage cargo run
```

Em outro terminal:

```bash
cd worker
ULTRASTREAM_STORAGE_DIR=../storage cargo run
```

Para executar o encoder novo localmente:

```bash
cd encoder
ULTRASTREAM_STORAGE_DIR=../storage cargo run
```

## Funcionalidades

- Biblioteca de videos comprimidos com busca visual por cards
- Upload local por drag and drop
- API Rust para upload de arquivos grandes via multipart
- Encoder Rust assincrono com FFmpeg/FFprobe
- Decisao automatica entre H.264, H.265 e AV1
- CRF dinamico, presets medium/slow/veryslow, remocao de metadata, downscale adaptativo e reducao de FPS quando apropriado
- Analise content-aware de brilho, movimento e complexidade
- Loop de qualidade com alvo VMAF >= 93 quando FFmpeg tiver `libvmaf`
- Fallback de estimativa perceptual quando `libvmaf` nao estiver compilado na imagem FFmpeg
- Ladder de streaming 240p, 360p, 480p, 720p e 1080p
- Master playlist HLS e playlists por rendition
- Thumbnail e metadata
- Streaming por chunks usando `Range` e HLS quando disponivel
- Integracao opcional com TMDB via API key no frontend
- Analise tecnica em `/analysis`

## WebAssembly

O modulo `wasm/` implementa filtros e analise:

- `grayscale`
- `blur`
- `edge_detection`
- `thumbnail`
- `compress_rle`
- `frame_luma_histogram`
- `motion_score`
- `suggest_crf`

O benchmark legado executa filtros JS vs WASM. No produto principal, o WASM e usado como pre-analise no client para estimar movimento e sugerir CRF antes do encoder fazer encoding real.

- tempo total
- media por frame
- FPS estimado
- CPU estimado

## Pipeline de compressao

1. Upload do original para `storage/originals`
2. Backend cria metadata em `storage/metadata` e job em `storage/jobs`
3. Encoder Rust processa job
4. FFprobe extrai resolucao, bitrate, FPS e duracao
5. Encoder escolhe codec/CRF/escala/FPS
6. Encoder gera renditions MP4 por resolucao
7. Encoder tenta calcular VMAF original vs comprimido
8. Se VMAF ficar abaixo de 93, reduz CRF e tenta novamente
9. FFmpeg empacota cada rendition em HLS
10. Encoder cria master playlist adaptativa e thumbnail
11. Backend serve original, MP4 otimizado ou HLS por `Range`

## UltraStream Pro Encoder

O encoder cria uma ladder baseada na altura do original:

```txt
240p   bitrate baixo para mobile/rede ruim
360p   baseline leve
480p   SD eficiente
720p   HD equilibrado
1080p  Full HD, quando o original permite
```

A estrategia de codec e automatica:

- AV1: originais 4K ou bitrate muito alto, buscando maxima reducao.
- H.265/HEVC: videos 1080p+ ou bitrate medio/alto.
- H.264: fallback de compatibilidade e encode mais rapido.

Cada rendition recebe:

- CRF ajustado por complexidade;
- maxrate/bufsize por resolucao;
- preset medium, slow ou veryslow;
- VMAF medido ou estimado;
- playlist HLS propria.

## Metricas exibidas

Para cada video a biblioteca mostra:

- tamanho original vs tamanho final HLS;
- percentual de reducao;
- codec selecionado;
- CRF;
- VMAF medio;
- tempo de encoding;
- ladder com resolucao, bitrate, codec e VMAF por rendition.

## Conclusao tecnica

Use WASM para pre-processamento:

- histograma por frame
- detecao de movimento
- sugestao de CRF
- tarefas CPU-bound pequenas antes do upload

Nao use WASM para:

- manipular DOM
- substituir FFmpeg
- substituir `<video>`
- streaming/HLS em si
- tentar acessar GPU diretamente

## Resultados esperados

Os resultados dependem do material:

- Videos 4K ou bitrate muito alto: H.265/AV1 tendem a reduzir bastante.
- Videos ja muito comprimidos: ganhos menores e risco maior de artefatos.
- AV1: melhor tamanho, maior tempo de encode.
- H.264: mais compativel e rapido.

```txt
E possivel comprimir drasticamente sem perder qualidade?
Lossless real: raramente.
Visualmente sem perda: sim, frequentemente 40% a 80% em bons candidatos quando VMAF permanece acima de 93.
```

## Testes reais

Fluxo recomendado para registrar comparacoes:

1. Suba o ambiente com `docker-compose up --build`.
2. Envie um arquivo MP4/MKV/MOV pela tela inicial.
3. Aguarde o status `completed`.
4. Compare `Original`, `Comprimido`, `Reducao`, `Codec`, `VMAF` e ladder.
5. Capture prints da biblioteca e da pagina `/analysis`.

Observacao: a disponibilidade de VMAF depende do FFmpeg instalado na imagem. Quando o filtro `libvmaf` nao existir, o encoder continua gerando ladder/HLS e marca a qualidade com estimativa perceptual conservadora.
