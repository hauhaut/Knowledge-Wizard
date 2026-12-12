// Fifteen queries with relevance labels for corpus.cjs. Labelled by hand before any retrieval code existed.
// relevant: the sources a reader would need to answer the query, each with a phrase from the passage that answers it.
// A null phrase means the query names the whole source (a title), so no single passage answers it.
// Several queries share vocabulary with a source that is not relevant (python gil/packaging, hurricane/tornado wind speeds,
// postgres/sqlite, olive oil/fasting on heart disease), and three use words the source never uses.
module.exports = [
  { q: "what cone temperature is stoneware glaze fired to", relevant: { kiln: "cone 6 (1,222 °C" } },
  { q: "how often should I feed my sourdough starter", relevant: { sourdough: "fed every 12 hours" } },
  { q: "how many watts does the rover's nuclear power source produce", relevant: { rover: "about 110 watts" } },
  { q: "python global interpreter lock removal", relevant: { gil: "PEP 703" } },
  { q: "python packaging build backend", relevant: { packaging: "build-backend" } },
  { q: "congestion control that models bandwidth and round trip time", relevant: { bbr: "the bottleneck bandwidth and the round-trip propagation time" } },
  { q: "table bloat and autovacuum settings", relevant: { vacuum: "autovacuum_vacuum_scale_factor of 0.2" } },
  { q: "category 5 hurricane wind speed", relevant: { hurricane: "157 mph or higher" } },
  { q: "does olive oil and nuts lower heart disease risk", relevant: { predimed: "extra-virgin olive oil or mixed nuts" } },
  { q: "slope of Roman aqueducts", relevant: { aqueduct: "falls only 17 metres" } },
  { q: "how long to answer a data subject access request", relevant: { gdpr: "within one month" } },
  { q: "why do batteries lose capacity over time", relevant: { battery: "SEI layer" } },
  { q: "how do bees tell each other where flowers are", relevant: { bees: "waggle run" } },
  { q: "how to cut winter heating energy use", relevant: { heatpump: "coefficient of performance", insulation: "Air sealing comes first" } },
  { q: "Hanseatic League", relevant: { hansa: null } },
];
