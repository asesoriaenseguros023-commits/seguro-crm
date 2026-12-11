// Llave de cruce de tomadores (Pulso de Primas).
//
// Problema que resuelve: el cruce 2025 -> 2026 comparaba nombres escritos a
// mano u OCR casi iguales ("FORESTAL CIMITARRA SA" vs "FORESTAL CIMITARRA
// S.A. ") y cada diferencia de puntos, tildes o sufijo legal partia un mismo
// cliente en dos filas. En vez de agregar un alias por cada caso, todos los
// nombres se reducen a una LLAVE canonica y se agrupan por ella.
//
// La llave solo se usa para agrupar: el nombre que se muestra sigue siendo
// una de las escrituras reales (ver canonizarTomadores).

// Sufijos legales que no distinguen a un cliente de otro.
const SUFIJOS_LEGALES = new Set(["SA", "SAS", "LTDA", "LTD", "SCA", "ESP", "EU", "CIA"]);

export function claveTomador(nombre) {
  const s = String(nombre || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // tildes y la tilde de la N
    .toUpperCase()
    .replace(/\./g, "")                                // "S.A.S." -> "SAS"
    .replace(/[^A-Z0-9]+/g, " ")                        // comas, &, guiones, parentesis, espacios dobles
    .trim();
  if (!s) return "";
  const tokens = s.split(" ");
  // Quita sufijos legales al final (puede haber mas de uno: "LTDA SA").
  while (tokens.length > 1 && SUFIJOS_LEGALES.has(tokens[tokens.length - 1])) tokens.pop();
  // Orden de palabras irrelevante ("GUTIERREZ MORENO DANIEL" = "DANIEL
  // GUTIERREZ MORENO") y plural/singular igual ("BANDA" = "BANDAS").
  return tokens.map(raizPalabra).sort().join(" ");
}

export function raizPalabra(t) {
  return t.length > 4 && t.endsWith("S") ? t.slice(0, -1) : t;
}

// Reescribe r.tomador de TODAS las filas para que un mismo cliente tenga una
// sola escritura en los dos años. `alias` = {nombreMalEscrito: nombreCorrecto}
// para los casos que ninguna regla automatica puede adivinar (errores de
// digitacion, nombres incompletos).
export function canonizarTomadores(rows2026, rows2025, alias) {
  const aliasPorClave = {};
  Object.keys(alias).forEach((k) => { aliasPorClave[claveTomador(k)] = alias[k]; });
  const destinosAlias = new Set(Object.values(alias));

  const todas = [...rows2026, ...rows2025];
  todas.forEach((r) => {
    if (!r.tomador) return;
    if (r.tomador.indexOf(",") !== -1) r.tomador = r.tomador.replace(/,\s*/g, " ");
    r.tomador = r.tomador.replace(/\s+/g, " ").trim();
    const a = aliasPorClave[claveTomador(r.tomador)];
    if (a) r.tomador = a;
  });

  // Escrituras reales por llave; gana el alias, luego la mas usada en 2026,
  // luego la mas usada en 2025.
  const porClave = {};
  const cuenta = (rows, peso) => rows.forEach((r) => {
    if (!r.tomador) return;
    const k = claveTomador(r.tomador);
    if (!k) return;
    const m = porClave[k] || (porClave[k] = {});
    m[r.tomador] = (m[r.tomador] || 0) + peso;
  });
  cuenta(rows2026, 1000);
  cuenta(rows2025, 1);
  const mostrar = {};
  Object.keys(porClave).forEach((k) => {
    const opciones = Object.keys(porClave[k]);
    const deAlias = opciones.find((o) => destinosAlias.has(o));
    mostrar[k] = deAlias || opciones.sort((a, b) => porClave[k][b] - porClave[k][a] || a.length - b.length)[0];
  });
  todas.forEach((r) => {
    if (!r.tomador) return;
    const k = claveTomador(r.tomador);
    if (k && mostrar[k]) r.tomador = mostrar[k];
  });
}
