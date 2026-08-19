// orgspark — the forecast: the org's weather, deterministically derived from
// approved findings + the Dangeometer. The Cloudy brand layer with real
// thresholds underneath (never a vibe, always a computation).

export function buildForecast(findingsDoc, scorecard) {
  const F = findingsDoc?.findings ?? [];
  const p1 = F.filter((f) => f.priority === "P1").length;
  const reds = scorecard?.summary?.red ?? 0;

  if (p1 >= 8 || (p1 >= 5 && reds >= 3)) {
    return { level: "orgnado", icon: "🌪️", label: "Orgnado", line: `Orgnado conditions: ${p1} critical findings. Deploy the De-Mutation Plan.` };
  }
  if (p1 >= 4 || reds >= 3) {
    return { level: "storm", icon: "⛈️", label: "Storm warning", line: `Storm warning: ${p1} P1 finding(s), ${reds} red vital(s). Prioritise the De-Mutation Plan.` };
  }
  if (p1 >= 1 || reds >= 1) {
    return { level: "cloudy", icon: "☁️", label: "Cloudy", line: "Cloudy with a chance of tech debt — address the P1s before they compound." };
  }
  if (F.length > 0) {
    return { level: "partly", icon: "⛅", label: "Partly cloudy", line: "Partly cloudy: minor findings only. A well-timed cleanup keeps it that way." };
  }
  return { level: "sunny", icon: "☀️", label: "Sunny", line: "Sunny: no findings in scope. Enjoy it — and re-run after the next release." };
}
