// Fictional demo catalog and original vector artwork. Prices are DOP centavos.
export const products = [
  ['gpu-aurora', 'Aurora X8 · Edición Demo', 'NEXUS', 'Componentes', 3299900, 8, 'Gráficos para tu próximo universo.', '8 GB demo|Doble ventilador|Iluminación violeta', 'gpu', '#a78bfa', 'Destacado'],
  ['cpu-nova', 'Nova Core 6 · Demo', 'ORBIT', 'Componentes', 1249900, 14, 'El centro de tu próxima creación.', '6 núcleos demo|Disipador incluido|Formato compacto', 'cpu', '#56dbf2'],
  ['ram-flux', 'Flux RGB 32 · Demo', 'PULSE', 'Componentes', 649900, 18, 'Más espacio para todas tus ideas.', 'Kit 2 × 16 GB demo|Luz RGB|Perfil bajo', 'ram', '#ff73bc', 'Nuevo'],
  ['keyboard-wave', 'Wave TKL · Demo', 'PULSE', 'Periféricos', 549900, 20, 'Cada tecla, una nueva posibilidad.', 'Formato TKL|Cable USB|Teclas retroiluminadas', 'keyboard', '#a78bfa'],
  ['mouse-drift', 'Drift One · Demo', 'ORBIT', 'Periféricos', 249900, 25, 'Diseñado para seguir tu ritmo.', 'Conexión USB|6 botones demo|Luz ambiental', 'mouse', '#56dbf2'],
  ['headset-echo', 'Echo Studio · Demo', 'PULSE', 'Periféricos', 429900, 12, 'Sumérgete en tu espacio sonoro.', 'Micrófono flexible|Diadema acolchada|Conexión por cable', 'headset', '#ff73bc'],
  ['monitor-horizon', 'Horizon 27 · Demo', 'NEXUS', 'Monitores', 1849900, 9, 'Una ventana más amplia a tus mundos.', '27 pulgadas demo|Panel plano|Soporte ajustable', 'monitor', '#a78bfa', 'Favorito'],
  ['monitor-arc', 'Arc 24 · Demo', 'ORBIT', 'Monitores', 1199900, 11, 'Dale un nuevo ángulo a tu escritorio.', '24 pulgadas demo|Marco delgado|Base compacta', 'monitor', '#56dbf2'],
  ['laptop-vertex', 'Vertex 15 · Demo', 'NEXUS', 'Laptops', 5899900, 6, 'Tu estudio, donde quieras crear.', 'Pantalla 15 pulgadas demo|16 GB demo|512 GB demo', 'laptop', '#a78bfa', 'Nuevo'],
  ['laptop-roam', 'Roam 14 · Demo', 'ORBIT', 'Laptops', 4299900, 7, 'Ligera de equipaje. Llena de ideas.', 'Pantalla 14 pulgadas demo|8 GB demo|256 GB demo', 'laptop', '#56dbf2'],
].map(([id, name, brand, category, price, stock, description, specs, shape, color, badge]) => ({ id, name, brand, category, price, stock, description: `${description} Producto ficticio de demostración; no está a la venta.`, specs: specs.split('|'), shape, color, ...(badge ? { badge } : {}), image: `/api/images/${id}.svg` }));

export function illustration({ shape, color }) {
  const bodies = {
    gpu: '<path d="M85 117h310v134H85z"/><path d="M115 251v16h260v-16M395 145h16v85h-16"/><circle cx="172" cy="183" r="45"/><circle cx="304" cy="183" r="45"/><path d="m149 158 46 50m0-50-46 50m132-50 46 50m0-50-46 50"/>',
    cpu: '<rect x="154" y="92" width="172" height="172" rx="20"/><rect x="179" y="117" width="122" height="122" rx="10"/><path d="M180 76v16m30-16v16m30-16v16m30-16v16m30-16v16M180 264v16m30-16v16m30-16v16m30-16v16m30-16v16M138 118h16m-16 30h16m-16 30h16m-16 30h16m-16 30h16m172-120h16m-16 30h16m-16 30h16m-16 30h16m-16 30h16"/>',
    ram: '<rect x="80" y="116" width="320" height="80" rx="8"/><rect x="80" y="216" width="320" height="44" rx="6"/><path d="M100 115h280M100 215h280"/><path d="M108 143h40v30h-40zm58 0h40v30h-40zm58 0h40v30h-40zm58 0h40v30h-40zm58 0h40v30h-40z"/>',
    keyboard: '<path d="m83 125 311 5 29 112H57z"/><path d="M99 148h282m-290 24h296m-302 24h309m-317 24h325M120 148l-9 48m49-48-5 48m45-48-2 48m42-48v48m40-48 2 48m38-48 5 48m35-48 9 48M160 220h150"/>',
    mouse: '<path d="M240 83c-80 0-89 65-84 129 3 45 38 71 84 71s81-26 84-71c5-64-4-129-84-129Z"/><path d="M240 84v91m-82 9h164"/><rect x="231" y="116" width="18" height="36" rx="9"/>',
    headset: '<path d="M135 203v-44a105 105 0 0 1 210 0v44M155 159a85 85 0 0 1 170 0"/><rect x="117" y="175" width="58" height="91" rx="23"/><rect x="305" y="175" width="58" height="91" rx="23"/><path d="M335 265q0 35-71 29"/><rect x="239" y="284" width="38" height="17" rx="8"/>',
    monitor: '<rect x="66" y="71" width="348" height="201" rx="14"/><path d="M83 88h314v165H83zM216 272v28h-42v12h132v-12h-42v-28"/><path d="m84 224 101-86 79 59 132-83M84 247l100-77 80 65 132-88"/>',
    laptop: '<path d="M112 74h256l13 183H99zM99 257l-47 42q-2 12 16 12h344q18 0 16-12l-47-42"/><path d="M128 91h224l10 147H118zM78 289h324m-195 0 3 15h60l3-15M136 257l-8 21m42-21-4 21m40-21v21m40-21v21m40-21 4 21m34-21 8 21"/><path d="m120 220 75-77 66 64 97-96"/>',
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 360" role="img" aria-label="Ilustración original de hardware ficticio"><defs><radialGradient id="g"><stop stop-color="${color}" stop-opacity=".22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient><linearGradient id="b" x2="1" y2="1"><stop stop-color="#252335"/><stop offset="1" stop-color="#10131f"/></linearGradient></defs><ellipse cx="240" cy="190" rx="225" ry="170" fill="url(#g)"/><ellipse cx="240" cy="316" rx="147" ry="13" fill="#080b13" opacity=".6"/><g fill="url(#b)" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${bodies[shape]}</g><path d="M63 48h22m-11-11v22M397 294h15m-7-7v14" stroke="${color}" opacity=".4"/></svg>`;
}
