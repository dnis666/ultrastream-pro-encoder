import { CompressDashboard } from "@/components/compress-dashboard";

export default function UploadPage() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6">
        <p className="text-sm font-medium text-cyan">Upload + compressao automatica</p>
        <h1 className="mt-2 text-3xl font-black text-white">Encoding ingest</h1>
      </div>
      <CompressDashboard />
    </section>
  );
}
