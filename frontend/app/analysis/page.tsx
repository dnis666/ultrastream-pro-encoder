const rows = [
  ["H.264", "Compatibilidade maxima", "Otimo baseline para web, encode rapido e suporte universal. Menor eficiencia que H.265/AV1."],
  ["H.265 / HEVC", "Bibliotecas pessoais e 4K", "Reduz bastante em alta resolucao, mas suporte web/licenciamento variam por plataforma."],
  ["AV1", "Maxima compressao", "Excelente eficiencia para arquivos grandes, porem encode e muito mais lento."],
  ["VMAF >= 93", "Controle perceptual", "Mede degradacao percebida comparando original e comprimido; guia o loop de ajuste de CRF."],
  ["HLS ladder", "Streaming adaptativo", "Gera 240p, 360p, 480p, 720p e 1080p para reduzir buffer e entregar qualidade conforme rede/device."],
  ["Lossless", "Arquivamento tecnico", "Preserva todos os dados, mas raramente entrega reducoes grandes em video real."],
  ["Visually lossless", "Streaming e portfolio", "Remove redundancia perceptual; pode parecer identico apesar de alterar os pixels."],
];

export default function AnalysisPage() {
  return (
    <section className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <p className="text-sm font-medium text-cyan">Conclusao tecnica honesta</p>
      <h1 className="mt-2 text-4xl font-black text-white">E possivel comprimir drasticamente sem perder qualidade?</h1>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="rounded border border-line bg-panel p-5">
          <p className="text-3xl font-black text-signal">Lossless real: raro</p>
          <p className="mt-2 leading-7 text-slate-300">
            Compressao sem perda preserva pixels e audio com exatidao. Em video natural, isso normalmente nao reduz 40% a 80% sem custo alto ou casos muito especificos.
          </p>
        </div>
        <div className="rounded border border-line bg-panel p-5">
          <p className="text-3xl font-black text-cyan">Visualmente sem perda: possivel</p>
          <p className="mt-2 leading-7 text-slate-300">
            CRF bem escolhido, codec moderno, escala adaptativa e filtros conservadores podem gerar arquivos muito menores mantendo percepcao praticamente identica.
          </p>
        </div>
      </div>

      <div className="mt-8 overflow-hidden rounded border border-line">
        <table className="w-full border-collapse bg-panel text-left text-sm">
          <thead className="bg-white/[0.08] text-slate-300">
            <tr>
              <th className="p-4">Tecnica</th>
              <th className="p-4">Quando usar</th>
              <th className="p-4">Trade-off</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([tech, when, tradeoff]) => (
              <tr key={tech} className="border-t border-line">
                <td className="p-4 font-semibold text-white">{tech}</td>
                <td className="p-4 text-cyan">{when}</td>
                <td className="p-4 leading-6 text-slate-300">{tradeoff}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-8 space-y-5 leading-8 text-slate-300">
        <h2 className="text-2xl font-bold text-white">Como o pipeline decide</h2>
        <p>
          O UltraStream Pro Encoder usa FFprobe para ler resolucao, bitrate, FPS e duracao. Depois amostra frames com FFmpeg para estimar movimento, brilho e variacao de cena. A estrategia escolhe H.264 para compatibilidade, H.265 para dispositivos modernos e AV1 para originais grandes onde tempo de encode compensa.
        </p>
        <h2 className="text-2xl font-bold text-white">Por que Netflix usa VMAF</h2>
        <p>
          PSNR e tamanho de arquivo nao dizem se o usuario percebeu perda. VMAF combina sinais perceptuais e compara original vs encode, permitindo um pipeline baseado em qualidade: o encoder tenta comprimir agressivamente e reduz o CRF quando a rendition cai abaixo do alvo 93.
        </p>
        <h2 className="text-2xl font-bold text-white">CRF, two-pass e bitrate adaptativo</h2>
        <p>
          CRF controla qualidade visual alvo. Presets medium, slow e veryslow trocam tempo por eficiencia. O ladder define maxrate/bufsize por resolucao para evitar renditions pesadas demais. Two-pass e util quando existe alvo estrito de bitrate; neste produto, qualidade perceptual guia primeiro e bitrate entra como trilho de streaming.
        </p>
        <h2 className="text-2xl font-bold text-white">Por que AV1 e superior</h2>
        <p>
          AV1 costuma preservar detalhes com menos bits que H.264/H.265, especialmente em alta resolucao. O custo e tempo de CPU e compatibilidade: por isso o pipeline mantem fallback H.265/H.264 e expõe codec por asset.
        </p>
        <h2 className="text-2xl font-bold text-white">Por que lossless e inviavel em streaming</h2>
        <p>
          Streaming precisa de bitrate previsivel, troca de qualidade e baixo buffer. Lossless preserva pixels, mas normalmente gera arquivos grandes demais. O limite real sem perda perceptivel vem de combinar VMAF alto, CRF adequado, escala conservadora e codec moderno.
        </p>
        <h2 className="text-2xl font-bold text-white">Papel do WebAssembly</h2>
        <p>
          WASM nao substitui FFmpeg nem codecs nativos. Ele entra antes do upload/encode para analisar frames no cliente: histograma, movimento e sugestao inicial de CRF. A compressao real fica no worker Rust com FFmpeg.
        </p>
      </div>
    </section>
  );
}
