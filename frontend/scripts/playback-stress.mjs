const target = process.env.PLAYBACK_URL ?? "http://localhost:3001";
const iterations = Number(process.env.PLAYBACK_ITERATIONS ?? 12);

console.log(`[playback-stress] target=${target} iterations=${iterations}`);
console.log("[playback-stress] Open the page, start a video, then run this in DevTools if browser automation is unavailable:");
console.log(`
const video = document.querySelector("video");
if (!video) throw new Error("No video element found");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const snapshot = () => ({
  time: video.currentTime,
  duration: video.duration,
  paused: video.paused,
  src: video.currentSrc || video.src,
  readyState: video.readyState,
  networkState: video.networkState,
});
const firstSrc = snapshot().src;
await video.play();
for (let i = 0; i < ${iterations}; i++) {
  await sleep(800);
  const before = snapshot();
  if (Number.isFinite(video.duration) && video.duration > 20) {
    video.currentTime = Math.min(video.duration - 5, Math.max(1, (i + 1) * video.duration / (${iterations} + 1)));
  }
  await sleep(500);
  if (i % 3 === 0) {
    video.pause();
    await sleep(250);
    await video.play();
  }
  const after = snapshot();
  console.log("[stress]", { i, before, after });
  if (after.src !== firstSrc) throw new Error("Source changed during playback");
  if (i > 1 && after.time < 0.5 && !video.ended) throw new Error("Unexpected reset to start");
}
console.log("[stress] completed without source reset");
`);
