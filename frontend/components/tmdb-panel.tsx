"use client";

import { apiUrl, attachTmdb, removeTmdb, TmdbMetadata, VideoAsset } from "@/lib/api";
import { Calendar, Clapperboard, DollarSign, Film, Globe2, Loader2, Play, RefreshCw, Search, Star, Trash2, Tv } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const imageBase = "https://image.tmdb.org/t/p";
const detailsCache = new Map<string, TmdbDetails>();

type TmdbSearchResult = {
  id: number;
  media_type: "movie" | "tv";
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  poster_path: string | null;
  overview?: string;
};

type TmdbDetails = {
  id: number;
  media_type: "movie" | "tv";
  title?: string;
  name?: string;
  overview?: string;
  tagline?: string;
  poster_path: string | null;
  backdrop_path: string | null;
  release_date?: string;
  first_air_date?: string;
  runtime?: number;
  episode_run_time?: number[];
  genres?: { name: string }[];
  vote_average?: number;
  original_language?: string;
  origin_country?: string[];
  production_countries?: { iso_3166_1: string }[];
  status?: string;
  budget?: number;
  revenue?: number;
  number_of_seasons?: number;
  number_of_episodes?: number;
  seasons?: {
    season_number: number;
    name: string;
    overview?: string;
    episode_count?: number;
    air_date?: string;
    poster_path?: string | null;
  }[];
  credits?: {
    cast?: { id: number; name: string; character?: string; profile_path?: string | null }[];
    crew?: { id: number; name: string; job?: string; profile_path?: string | null }[];
  };
  aggregate_credits?: {
    cast?: { id: number; name: string; roles?: { character?: string }[]; profile_path?: string | null }[];
    crew?: { id: number; name: string; jobs?: { job?: string }[]; profile_path?: string | null }[];
  };
  videos?: { results?: { site: string; type: string; key: string }[] };
  images?: {
    backdrops?: { file_path: string }[];
    posters?: { file_path: string }[];
  };
};

type SeasonDetails = {
  season_number: number;
  episodes?: { id: number; episode_number: number; name: string; overview?: string; still_path?: string | null; vote_average?: number }[];
};

type TmdbEpisode = NonNullable<SeasonDetails["episodes"]>[number];

export function TmdbDetailsPanel({ asset, onUpdated }: { asset?: VideoAsset; onUpdated: () => Promise<void> }) {
  const [apiKey, setApiKey] = useState(() => {
    if (typeof window === "undefined") return "";
    return window.localStorage.getItem("ultrastream.tmdbKey") ?? "";
  });
  const [details, setDetails] = useState<TmdbDetails | null>(null);
  const [detailsAssetId, setDetailsAssetId] = useState<string | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedSeason, setSelectedSeason] = useState<number | null>(asset?.tmdb?.season ?? null);
  const [selectedEpisode, setSelectedEpisode] = useState<TmdbEpisode | null>(
    asset?.tmdb?.episode
      ? {
          id: Number(`${asset.tmdb.tmdbId}${asset.tmdb.season ?? 0}${asset.tmdb.episode}`),
          episode_number: asset.tmdb.episode,
          name: asset.tmdb.episodeName ?? `Episodio ${asset.tmdb.episode}`,
          overview: asset.tmdb.episodeOverview ?? "",
          still_path: null,
        }
      : null,
  );
  const [seasonDetails, setSeasonDetails] = useState<Record<number, SeasonDetails>>({});
  const [loadingSeason, setLoadingSeason] = useState(false);
  const activeDetails = detailsAssetId === asset?.id ? details : null;
  const metadata = activeDetails ? detailsToMetadata(activeDetails, selectedSeason, selectedEpisode) : asset?.tmdb ?? null;
  const match = useMemo(() => parseMediaFilename(asset?.originalFilename ?? asset?.title ?? ""), [asset]);

  useEffect(() => {
    if (apiKey) window.localStorage.setItem("ultrastream.tmdbKey", apiKey);
  }, [apiKey]);

  async function loadDetails(result: TmdbSearchResult) {
    if (!apiKey) return;
    setLoadingDetails(true);
    try {
      const next = await fetchDetails(apiKey, result.media_type, result.id);
      setDetails(next);
      setDetailsAssetId(asset?.id ?? null);
      let season = selectedSeason;
      let episode = selectedEpisode;
      if (next.media_type === "tv" && match.season) {
        season = match.season;
        setSelectedSeason(match.season);
        const nextSeason = await fetchSeason(apiKey, next.id, match.season);
        setSeasonDetails((current) => ({ ...current, [match.season!]: nextSeason }));
        episode = nextSeason.episodes?.find((item) => item.episode_number === match.episode) ?? null;
        setSelectedEpisode(episode);
      }
      const nextMetadata = detailsToMetadata(next, season, episode);
      if (asset) {
        setSaving(true);
        await attachTmdb(asset.id, nextMetadata);
        await onUpdated();
      }
    } finally {
      setSaving(false);
      setLoadingDetails(false);
    }
  }

  async function associate() {
    if (!asset || !metadata) return;
    setSaving(true);
    try {
      await attachTmdb(asset.id, metadata);
      await onUpdated();
    } finally {
      setSaving(false);
    }
  }

  async function removeAssociation() {
    if (!asset) return;
    setSaving(true);
    try {
      await removeTmdb(asset.id);
      setDetails(null);
      setDetailsAssetId(null);
      await onUpdated();
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside className="min-w-0 overflow-hidden rounded border border-line bg-panel">
      <TmdbSearch
        apiKey={apiKey}
        setApiKey={setApiKey}
        asset={asset}
        onSelect={(result) => void loadDetails(result)}
      />

      {asset ? (
        <div className="border-t border-line">
          {loadingDetails ? <DetailsSkeleton /> : <RichDetails metadata={metadata} apiKey={apiKey} asset={asset} />}
          {activeDetails?.media_type === "tv" ? (
            <EpisodeSelector
              apiKey={apiKey}
              details={activeDetails}
              asset={asset}
              selectedSeason={selectedSeason}
              selectedEpisode={selectedEpisode}
              seasonDetails={seasonDetails}
              loadingSeason={loadingSeason}
              setLoadingSeason={setLoadingSeason}
              setSeasonDetails={setSeasonDetails}
              onSelect={async (season, episode) => {
                setSelectedSeason(season);
                setSelectedEpisode(episode);
                const nextMetadata = detailsToMetadata(activeDetails, season, episode);
                setSaving(true);
                try {
                  await attachTmdb(asset.id, nextMetadata);
                  await onUpdated();
                } finally {
                  setSaving(false);
                }
              }}
            />
          ) : null}
          <div className="flex flex-wrap gap-2 border-t border-line bg-black/20 p-4">
            <button
              className="inline-flex items-center gap-2 rounded bg-white px-4 py-2 text-sm font-black text-black transition hover:bg-cyan disabled:cursor-wait disabled:opacity-60"
              disabled={!metadata || saving}
              onClick={() => void associate()}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clapperboard className="h-4 w-4" />}
              Associar ao video
            </button>
            <button
              className="inline-flex items-center gap-2 rounded border border-line px-4 py-2 text-sm font-semibold text-slate-200 transition hover:bg-white/5 disabled:opacity-50"
              disabled={!activeDetails || saving}
              onClick={() => void associate()}
            >
              <RefreshCw className="h-4 w-4" />
              Atualizar metadata
            </button>
            <button
              className="inline-flex items-center gap-2 rounded border border-red-400/25 bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-100 transition hover:bg-red-500/20 disabled:opacity-50"
              disabled={!asset.tmdb || saving}
              onClick={() => void removeAssociation()}
            >
              <Trash2 className="h-4 w-4" />
              Remover associacao
            </button>
          </div>
        </div>
      ) : (
        <p className="border-t border-line p-5 text-sm leading-6 text-slate-400">Selecione ou envie um video para enriquecer metadata.</p>
      )}
    </aside>
  );
}

function EpisodeSelector({
  apiKey,
  details,
  asset,
  selectedSeason,
  selectedEpisode,
  seasonDetails,
  loadingSeason,
  setLoadingSeason,
  setSeasonDetails,
  onSelect,
}: {
  apiKey: string;
  details: TmdbDetails;
  asset: VideoAsset;
  selectedSeason: number | null;
  selectedEpisode: TmdbEpisode | null;
  seasonDetails: Record<number, SeasonDetails>;
  loadingSeason: boolean;
  setLoadingSeason: (value: boolean) => void;
  setSeasonDetails: Dispatch<SetStateAction<Record<number, SeasonDetails>>>;
  onSelect: (season: number, episode: TmdbEpisode | null) => Promise<void>;
}) {
  const seasons = (details.seasons ?? []).filter((season) => season.season_number > 0);
  const episodes = selectedSeason ? seasonDetails[selectedSeason]?.episodes ?? [] : [];

  async function chooseSeason(season: number) {
    setLoadingSeason(true);
    try {
      let next = seasonDetails[season];
      if (!next) {
        next = await fetchSeason(apiKey, details.id, season);
        setSeasonDetails((current) => ({ ...current, [season]: next }));
      }
      await onSelect(season, null);
    } finally {
      setLoadingSeason(false);
    }
  }

  return (
    <div className="border-t border-line bg-black/20 p-4">
      <p className="text-xs font-black uppercase tracking-[0.16em] text-cyan">Serie / temporada / episodio</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-400">
          Temporada
          <select
            className="mt-1 h-10 w-full rounded border border-line bg-black/40 px-3 text-sm text-white outline-none focus:border-cyan"
            value={selectedSeason ?? ""}
            onChange={(event) => void chooseSeason(Number(event.target.value))}
          >
            <option value="" disabled>Selecionar temporada</option>
            {seasons.map((season) => <option key={season.season_number} value={season.season_number}>{season.name || `Temporada ${season.season_number}`}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-400">
          Episodio
          <select
            className="mt-1 h-10 w-full rounded border border-line bg-black/40 px-3 text-sm text-white outline-none focus:border-cyan disabled:opacity-50"
            value={selectedEpisode?.episode_number ?? ""}
            disabled={!selectedSeason || loadingSeason}
            onChange={(event) => {
              const episode = episodes.find((item) => item.episode_number === Number(event.target.value)) ?? null;
              if (selectedSeason) void onSelect(selectedSeason, episode);
            }}
          >
            <option value="" disabled>{loadingSeason ? "Carregando episodios..." : "Selecionar episodio"}</option>
            {episodes.map((episode) => <option key={episode.id} value={episode.episode_number}>E{String(episode.episode_number).padStart(2, "0")} - {episode.name}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-3 rounded border border-line bg-black/30 p-3 text-sm text-slate-200">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-slate-500">Selecionado</p>
        <p className="mt-1 font-black text-white">{asset.tmdb?.title ?? details.name ?? details.title}</p>
        <p className="mt-1 text-cyan">
          {selectedSeason ? `Temporada ${selectedSeason}` : "Temporada pendente"}
          {selectedEpisode ? ` • E${String(selectedEpisode.episode_number).padStart(2, "0")} - ${selectedEpisode.name}` : ""}
        </p>
      </div>
    </div>
  );
}

export function TmdbSearch({ apiKey, setApiKey, asset, onSelect }: { apiKey: string; setApiKey: (value: string) => void; asset?: VideoAsset; onSelect: (result: TmdbSearchResult) => void }) {
  const [query, setQuery] = useState(() => parseMediaFilename(asset?.originalFilename ?? asset?.title ?? "").title);
  const [results, setResults] = useState<TmdbSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [selectedTitle, setSelectedTitle] = useState<string | null>(asset?.tmdb?.title ?? null);
  const rootRef = useRef<HTMLDivElement>(null);
  const autoMatchedRef = useRef(false);
  const match = useMemo(() => parseMediaFilename(asset?.originalFilename ?? asset?.title ?? ""), [asset]);
  const cleanSuggestion = match.title;

  const selectResult = useCallback((result: TmdbSearchResult) => {
    const title = displayTitle(result);
    setSelectedKey(`${result.media_type}-${result.id}`);
    setSelectedTitle(title);
    setQuery(title);
    setResults([]);
    setOpen(false);
    onSelect(result);
  }, [onSelect]);

  useEffect(() => {
    if (!apiKey || query.trim().length < 2) return;
    const timeout = window.setTimeout(() => {
      setLoading(true);
      void searchTmdb(apiKey, query, match.kind)
        .then((next) => {
          setResults(next);
          setOpen(true);
          if (!autoMatchedRef.current && !asset?.tmdb && match.kind === "tv" && match.season && next[0]) {
            autoMatchedRef.current = true;
            selectResult(next[0]);
          }
        })
        .finally(() => setLoading(false));
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [apiKey, asset?.tmdb, match.kind, match.season, query, selectResult]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <div ref={rootRef} className="relative space-y-3 p-4">
      <div>
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-cyan">TMDB discovery</p>
        <h2 className="mt-1 text-xl font-black text-white">Metadata cinematografica</h2>
      </div>
      <input
        className="h-10 w-full rounded border border-line bg-black/35 px-3 text-sm text-slate-100 outline-none transition focus:border-cyan"
        placeholder="TMDB API key"
        value={apiKey}
        onChange={(event) => setApiKey(event.target.value)}
      />
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-500" />
        <input
          className="h-11 w-full rounded border border-line bg-black/35 pl-10 pr-3 text-sm text-white outline-none transition focus:border-cyan"
          placeholder="Buscar titulo"
          value={query}
          onFocus={() => results.length && setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedKey(null);
            setSelectedTitle(null);
          }}
        />
        <TmdbResultsDropdown results={open && apiKey && query.trim().length >= 2 ? results : []} loading={open && loading} selectedKey={selectedKey} onSelect={selectResult} />
      </div>
      {selectedTitle ? (
        <div className="inline-flex w-fit items-center gap-2 rounded-full border border-cyan/25 bg-cyan/10 px-3 py-1 text-xs font-bold text-cyan">
          Selecionado
          <span className="max-w-52 truncate text-slate-100">{selectedTitle}</span>
        </div>
      ) : null}
      {cleanSuggestion ? (
        <button className="text-xs font-semibold text-slate-400 transition hover:text-cyan" onClick={() => setQuery(cleanSuggestion)}>
          Auto match: {cleanSuggestion}{match.season ? ` • S${String(match.season).padStart(2, "0")}E${String(match.episode ?? 0).padStart(2, "0")}` : ""}
        </button>
      ) : null}
    </div>
  );
}

export function TmdbResultsDropdown({ results, loading, selectedKey, onSelect }: { results: TmdbSearchResult[]; loading: boolean; selectedKey: string | null; onSelect: (result: TmdbSearchResult) => void }) {
  if (loading) {
    return <div className="absolute left-0 right-0 top-full z-20 mt-2 rounded border border-line bg-slate-950/95 p-3 text-sm text-slate-300 shadow-2xl">Buscando no TMDB...</div>;
  }
  if (!results.length) return null;

  return (
    <div className="absolute left-0 right-0 top-full z-20 mt-2 max-h-96 overflow-auto rounded border border-line bg-slate-950/95 p-2 shadow-2xl backdrop-blur">
      {results.map((item) => (
        <button key={`${item.media_type}-${item.id}`} className={`group grid w-full grid-cols-[46px_1fr_auto] gap-3 rounded p-2 text-left transition hover:bg-white/10 ${selectedKey === `${item.media_type}-${item.id}` ? "bg-cyan/10 ring-1 ring-cyan/30" : ""}`} onClick={() => onSelect(item)}>
          <img className="h-16 w-11 rounded object-cover transition group-hover:scale-105" src={poster(item.poster_path, "w92") ?? ""} alt="" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold text-white">{displayTitle(item)}</span>
            <span className="mt-1 block text-xs text-slate-400">{year(item)} • {item.media_type === "movie" ? "Filme" : "Serie"}</span>
            <span className="mt-1 line-clamp-1 text-xs text-slate-500">{item.overview}</span>
          </span>
          <span className="inline-flex items-center gap-1 self-start rounded bg-amber/15 px-2 py-1 text-xs font-bold text-amber">
            <Star className="h-3 w-3 fill-current" />
            {(item.vote_average ?? 0).toFixed(1)}
            {selectedKey === `${item.media_type}-${item.id}` ? <span className="ml-1 text-cyan">Selecionado</span> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

function RichDetails({ metadata, apiKey, asset }: { metadata: TmdbMetadata | null; apiKey: string; asset: VideoAsset }) {
  if (!metadata) return <EmptyDetails asset={asset} />;

  const yearText = metadata.releaseDate?.slice(0, 4) ?? "-";
  return (
    <div className="animate-[fadeIn_260ms_ease-out]">
      <section className="relative overflow-hidden p-5">
        {metadata.backdropUrl ? <img className="absolute inset-0 h-full w-full object-cover opacity-35 blur-sm scale-105" src={metadata.backdropUrl} alt="" /> : null}
        <div className="absolute inset-0 bg-gradient-to-br from-black via-black/80 to-black/35" />
        <div className="relative grid gap-4 sm:grid-cols-[120px_1fr]">
          <img className="aspect-[2/3] w-full rounded border border-white/10 object-cover shadow-2xl" src={metadata.posterUrl ?? ""} alt="" />
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
              <span className="inline-flex items-center gap-1"><Calendar className="h-3 w-3" />{yearText}</span>
              <span>{formatRuntime(metadata.runtime)}</span>
              <span className="inline-flex items-center gap-1 text-amber"><Star className="h-3 w-3 fill-current" />{metadata.voteAverage?.toFixed(1) ?? "-"}</span>
              <span>{metadata.mediaType === "tv" ? "Serie" : "Filme"}</span>
            </div>
            <h2 className="mt-2 text-3xl font-black leading-tight text-white">{metadata.title}</h2>
            {metadata.tagline ? <p className="mt-2 text-sm italic text-cyan">{metadata.tagline}</p> : null}
            <div className="mt-3 flex flex-wrap gap-2">
              {(metadata.genres ?? []).slice(0, 5).map((genre) => <span key={genre} className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold text-slate-100">{genre}</span>)}
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-5 p-5">
        <InfoGrid metadata={metadata} />
        <div>
          <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-400">Sinopse</h3>
          <p className="mt-2 text-sm leading-7 text-slate-200">{metadata.overview || "Sem sinopse disponivel."}</p>
        </div>
        <CastCarousel title="Elenco" items={metadata.cast ?? []} />
        <CastCarousel title="Diretor / Criadores" items={metadata.directors ?? []} />
        {metadata.trailerUrl ? <TrailerEmbed url={metadata.trailerUrl} /> : null}
        <MediaGallery backdrops={metadata.galleryBackdrops ?? []} posters={metadata.galleryPosters ?? []} />
        {metadata.mediaType === "tv" ? <SeasonAccordion metadata={metadata} apiKey={apiKey} /> : null}
        <EncodingSummary asset={asset} />
      </section>
    </div>
  );
}

export function CastCarousel({ title, items }: { title: string; items: NonNullable<TmdbMetadata["cast"]> }) {
  if (!items.length) return null;
  return (
    <div>
      <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-400">{title}</h3>
      <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
        {items.slice(0, 14).map((item) => (
          <div key={`${title}-${item.id}-${item.role}`} className="min-w-24">
            <img className="h-24 w-24 rounded object-cover transition hover:scale-105" src={item.profileUrl ?? ""} alt="" />
            <p className="mt-2 line-clamp-2 text-xs font-bold text-white">{item.name}</p>
            <p className="line-clamp-2 text-xs text-slate-500">{item.role}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MediaGallery({ backdrops, posters }: { backdrops: string[]; posters: string[] }) {
  const items = [...backdrops.slice(0, 6), ...posters.slice(0, 4)];
  if (!items.length) return null;
  return (
    <div>
      <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-400">Galeria</h3>
      <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
        {items.map((item) => (
          <img key={item} className="h-28 min-w-44 rounded object-cover transition hover:scale-[1.03]" src={item} alt="" />
        ))}
      </div>
    </div>
  );
}

function InfoGrid({ metadata }: { metadata: TmdbMetadata }) {
  return (
    <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
      <Info icon={<Globe2 className="h-3 w-3" />} label="Idioma" value={metadata.originalLanguage?.toUpperCase() ?? "-"} />
      <Info icon={<Film className="h-3 w-3" />} label="Status" value={metadata.status ?? "-"} />
      <Info icon={<Tv className="h-3 w-3" />} label="Pais" value={(metadata.originCountry ?? []).join(", ") || "-"} />
      <Info icon={<DollarSign className="h-3 w-3" />} label="Budget" value={money(metadata.budget)} />
      <Info icon={<DollarSign className="h-3 w-3" />} label="Revenue" value={money(metadata.revenue)} />
      {metadata.mediaType === "tv" ? <Info icon={<Tv className="h-3 w-3" />} label="Temporadas" value={`${metadata.seasons?.length ?? 0}`} /> : null}
    </div>
  );
}

function SeasonAccordion({ metadata, apiKey }: { metadata: TmdbMetadata; apiKey: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const [episodes, setEpisodes] = useState<Record<number, SeasonDetails["episodes"]>>({});

  async function toggle(seasonNumber: number) {
    setOpen((current) => current === seasonNumber ? null : seasonNumber);
    if (!apiKey || episodes[seasonNumber] || !metadata.tmdbId) return;
    const response = await fetch(`https://api.themoviedb.org/3/tv/${metadata.tmdbId}/season/${seasonNumber}?api_key=${apiKey}&language=pt-BR`);
    const json = (await response.json()) as SeasonDetails;
    setEpisodes((current) => ({ ...current, [seasonNumber]: json.episodes ?? [] }));
  }

  return (
    <div>
      <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-400">Temporadas</h3>
      <div className="mt-3 space-y-2">
        {(metadata.seasons ?? []).filter((season) => season.seasonNumber > 0).map((season) => (
          <div key={season.seasonNumber} className="rounded border border-line bg-black/20">
            <button className="flex w-full items-center justify-between p-3 text-left" onClick={() => void toggle(season.seasonNumber)}>
              <span className="font-bold text-white">{season.name}</span>
              <span className="text-xs text-slate-400">{season.episodeCount ?? "-"} episodios</span>
            </button>
            {open === season.seasonNumber ? (
              <div className="space-y-2 border-t border-line p-3">
                {(episodes[season.seasonNumber] ?? []).slice(0, 12).map((episode) => (
                  <div key={episode.id} className="grid grid-cols-[42px_1fr_auto] gap-2 text-xs">
                    <span className="font-bold text-cyan">E{episode.episode_number}</span>
                    <span className="text-slate-200">{episode.name}</span>
                    <span className="text-amber">{episode.vote_average?.toFixed(1) ?? "-"}</span>
                  </div>
                ))}
                {!episodes[season.seasonNumber]?.length ? <p className="text-xs text-slate-500">Carregando episodios...</p> : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function TrailerEmbed({ url }: { url: string }) {
  return (
    <div>
      <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-400">Trailer</h3>
      <iframe className="mt-3 aspect-video w-full rounded border border-line" src={url} title="Trailer" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
    </div>
  );
}

function EncodingSummary({ asset }: { asset: VideoAsset }) {
  return (
    <div className="rounded border border-line bg-black/20 p-3 text-xs text-slate-300">
      <p className="font-bold text-white">Encoding vinculado</p>
      <p className="mt-1">{asset.profile.codec.toUpperCase()} • CRF {asset.profile.crf} • VMAF {asset.metrics.vmafScore?.toFixed(1) ?? "-"}</p>
    </div>
  );
}

function EmptyDetails({ asset }: { asset: VideoAsset }) {
  return (
    <div className="grid min-h-96 place-items-center p-5 text-center">
      <div>
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-full border border-line bg-black/30">
          <Clapperboard className="h-6 w-6 text-cyan" />
        </div>
        <h3 className="mt-4 text-xl font-black text-white">Nenhum titulo associado</h3>
        <p className="mt-2 text-sm leading-6 text-slate-400">Use a busca inteligente para transformar {asset.title} em uma pagina rica de streaming.</p>
      </div>
    </div>
  );
}

function DetailsSkeleton() {
  return (
    <div className="space-y-4 p-5">
      <div className="h-52 animate-pulse rounded bg-white/10" />
      <div className="grid grid-cols-3 gap-3">
        <div className="h-16 animate-pulse rounded bg-white/10" />
        <div className="h-16 animate-pulse rounded bg-white/10" />
        <div className="h-16 animate-pulse rounded bg-white/10" />
      </div>
      <div className="h-28 animate-pulse rounded bg-white/10" />
    </div>
  );
}

function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded border border-line bg-black/20 p-3">
      <p className="flex items-center gap-1 text-slate-500">{icon}{label}</p>
      <p className="mt-1 font-bold text-slate-100">{value}</p>
    </div>
  );
}

async function searchTmdb(apiKey: string, query: string, preferredKind: "movie" | "tv" | "multi") {
  const endpoint = preferredKind === "tv" ? "search/tv" : preferredKind === "movie" ? "search/movie" : "search/multi";
  const url = new URL(`https://api.themoviedb.org/3/${endpoint}`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("query", query);
  url.searchParams.set("language", "pt-BR");
  const response = await fetch(url);
  const json = await response.json();
  return ((json.results ?? []) as TmdbSearchResult[])
    .map((item) => ({ ...item, media_type: item.media_type ?? preferredKind }))
    .filter((item) => item.media_type === "movie" || item.media_type === "tv")
    .slice(0, 8);
}

async function fetchDetails(apiKey: string, mediaType: "movie" | "tv", id: number): Promise<TmdbDetails> {
  const cacheKey = `${mediaType}-${id}`;
  const cached = detailsCache.get(cacheKey);
  if (cached) return cached;
  const url = new URL(`https://api.themoviedb.org/3/${mediaType}/${id}`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("language", "pt-BR");
  url.searchParams.set("append_to_response", mediaType === "tv" ? "aggregate_credits,videos,images" : "credits,videos,images");
  const response = await fetch(url);
  const json = (await response.json()) as TmdbDetails;
  const details = { ...json, media_type: mediaType };
  detailsCache.set(cacheKey, details);
  return details;
}

async function fetchSeason(apiKey: string, tvId: number, seasonNumber: number): Promise<SeasonDetails> {
  const url = new URL(`https://api.themoviedb.org/3/tv/${tvId}/season/${seasonNumber}`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("language", "pt-BR");
  const response = await fetch(url);
  return response.json();
}

function detailsToMetadata(details: TmdbDetails, season?: number | null, episode?: TmdbEpisode | null): TmdbMetadata {
  const isTv = details.media_type === "tv";
  const cast = isTv ? details.aggregate_credits?.cast : details.credits?.cast;
  const crew = isTv ? details.aggregate_credits?.crew : details.credits?.crew;
  const trailer = details.videos?.results?.find((video) => video.site === "YouTube" && (video.type === "Trailer" || video.type === "Teaser"));
  const episodeLabel = season && episode ? `S${String(season).padStart(2, "0")}E${String(episode.episode_number).padStart(2, "0")} - ${episode.name}` : null;
  const overview = episode?.overview || details.overview || "";
  return {
    tmdbId: String(details.id),
    mediaType: details.media_type,
    title: details.title ?? details.name ?? "Untitled",
    overview: episodeLabel ? `${episodeLabel}\n\n${overview}` : overview,
    posterUrl: poster(details.poster_path, "w500"),
    backdropUrl: poster(episode?.still_path ?? details.backdrop_path, "w1280"),
    tagline: details.tagline ?? null,
    releaseDate: details.release_date ?? details.first_air_date ?? null,
    runtime: details.runtime ?? details.episode_run_time?.[0] ?? null,
    genres: details.genres?.map((genre) => genre.name) ?? [],
    voteAverage: details.vote_average ?? null,
    originalLanguage: details.original_language ?? null,
    originCountry: details.origin_country ?? details.production_countries?.map((country) => country.iso_3166_1) ?? [],
    status: details.status ?? null,
    budget: details.budget ?? null,
    revenue: details.revenue ?? null,
    cast: (cast ?? []).slice(0, 18).map((item) => ({
      id: String(item.id),
      name: item.name,
      role: castRole(item),
      profileUrl: poster(item.profile_path, "w185"),
    })),
    directors: (crew ?? [])
      .filter((item) => isKeyCreative(item, isTv))
      .slice(0, 6)
      .map((item) => ({
        id: String(item.id),
        name: item.name,
        role: crewRole(item),
        profileUrl: poster(item.profile_path, "w185"),
      })),
    trailerUrl: trailer ? `https://www.youtube.com/embed/${trailer.key}` : null,
    galleryBackdrops: details.images?.backdrops?.slice(0, 8).map((image) => poster(image.file_path, "w780") ?? "").filter(Boolean) ?? [],
    galleryPosters: details.images?.posters?.slice(0, 8).map((image) => poster(image.file_path, "w342") ?? "").filter(Boolean) ?? [],
    seasons: details.seasons?.map((season) => ({
      seasonNumber: season.season_number,
      name: season.name,
      overview: season.overview ?? null,
      episodeCount: season.episode_count ?? null,
      airDate: season.air_date ?? null,
      posterUrl: poster(season.poster_path ?? null, "w185"),
    })) ?? [],
    season: season ?? null,
    episode: episode?.episode_number ?? null,
    episodeName: episode?.name ?? null,
    episodeOverview: episode?.overview ?? null,
    episodeStillUrl: poster(episode?.still_path ?? null, "w780"),
  };
}

function castRole(item: { character?: string; roles?: { character?: string }[] }) {
  return item.character ?? item.roles?.[0]?.character ?? null;
}

function crewRole(item: { job?: string; jobs?: { job?: string }[] }) {
  return item.job ?? item.jobs?.[0]?.job ?? null;
}

function isKeyCreative(item: { job?: string; jobs?: { job?: string }[] }, isTv: boolean) {
  if (isTv) return item.jobs?.some((job) => ["Creator", "Executive Producer", "Director"].includes(job.job ?? "")) ?? false;
  return ["Director", "Writer"].includes(item.job ?? "");
}

function poster(path: string | null | undefined, size: string) {
  return path ? `${imageBase}/${size}${path}` : null;
}

function displayTitle(item: TmdbSearchResult) {
  return item.title ?? item.name ?? "Untitled";
}

function year(item: TmdbSearchResult) {
  return (item.release_date ?? item.first_air_date ?? "").slice(0, 4) || "-";
}

function parseMediaFilename(value: string) {
  const normalized = value
    .replace(/\.[^.]+$/, "")
    .replace(/[._-]+/g, " ");
  const episode = normalized.match(/\bS(\d{1,2})E(\d{1,2})\b/i);
  const title = normalized
    .replace(/\bS\d{1,2}E\d{1,2}\b.*$/i, "")
    .replace(/\b(19|20)\d{2}\b.*$/i, "")
    .replace(/\b(1080p|720p|2160p|web[-_. ]?dl|bluray|x264|x265|h264|h265|dual|aac|starckfilmes)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    title,
    kind: episode ? "tv" as const : "multi" as const,
    season: episode ? Number(episode[1]) : null,
    episode: episode ? Number(episode[2]) : null,
  };
}

function formatRuntime(value?: number | null) {
  if (!value) return "-";
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  return hours ? `${hours}h ${minutes}min` : `${minutes}min`;
}

function money(value?: number | null) {
  if (!value) return "-";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}
