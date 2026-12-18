// SPDX-License-Identifier: AGPL-3.0-or-later
// Comprueba si los fallos de Mermaid que Sirena parchea siguen en una versión
// de Mermaid. Dibuja el ejemplo mínimo de cada parche (scripts/parches-mermaid.json)
// con esa versión sola, con su configuración por defecto, mide si el fallo
// aparece y consulta en GitHub el estado de sus incidencias. Escribe una tabla
// en Markdown, que el aviso semanal de versión nueva pone en su incidencia.
//
//   node scripts/comprobar-parches.mjs                         # la copia de vendor/mermaid
//   node scripts/comprobar-parches.mjs --mermaid <carpeta>     # otra versión
//
// <carpeta> es la de un paquete de Mermaid (package/dist) o la de vendor/mermaid:
// tiene que llevar mermaid.esm.min.mjs y chunks/mermaid.esm.min/. Hace falta
// Playwright con Chromium (npm i --no-save playwright; npx playwright install chromium).
// Termina con código 0 aunque algún fallo siga: el resultado es la tabla.
//
// Un parche con «escala» se dibuja con Chromium a esa escala de pantalla
// (--force-device-scale-factor), porque su fallo solo sale así; su control es
// el mismo ejemplo a escala 1.
//
// Desde Mermaid 13 las fórmulas las dibuja un complemento aparte,
// @mermaid-js/plugin-math. El script lo descarga de npm, en la misma versión, a
// una carpeta temporal y lo registra. Un ejemplo con fórmula solo se mide si la
// fórmula se ha dibujado: si no, la tabla pide comprobarlo a mano.

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opcion = (nombre, porDefecto) => {
  const i = args.indexOf(nombre);
  return i >= 0 && args[i + 1] ? args[i + 1] : porDefecto;
};
const carpetaMermaid = resolve(opcion('--mermaid', join(raiz, 'vendor', 'mermaid')));
if (!existsSync(join(carpetaMermaid, 'mermaid.esm.min.mjs'))) {
  console.error(`No está mermaid.esm.min.mjs en ${carpetaMermaid}.`);
  process.exit(1);
}
const version = opcion('--version', await leerVersion(carpetaMermaid));
const { parches } = JSON.parse(await readFile(join(raiz, 'scripts', 'parches-mermaid.json'), 'utf8'));

async function leerVersion(carpeta) {
  for (const archivo of [join(carpeta, 'VERSION'), join(carpeta, '..', 'package.json')]) {
    try {
      const texto = (await readFile(archivo, 'utf8')).trim();
      return archivo.endsWith('.json') ? JSON.parse(texto).version : texto;
    } catch (_) {
      // Se prueba el siguiente.
    }
  }
  return '¿?';
}

// Mediciones, que se ejecutan en la página. Cada una recibe el SVG dibujado y
// devuelve { sigue, detalle }: si el fallo se reproduce y con qué medida. Si no
// encuentra lo que tiene que medir, lanza un error: nunca da un resultado. Valen
// para los rótulos en HTML (Mermaid 12) y como texto SVG (Mermaid 13).
const AYUDAS = `
  const falta = (que) => { throw new Error('no se encontró ' + que); };
  const caja = (svg, id) => [...svg.querySelectorAll('g.node')].find((g) => g.dataset.id === id || g.id.includes('-' + id + '-')) || falta('la caja ' + id);
  // Rectángulo en pantalla de cada trozo de texto y de cada fórmula.
  const trozos = (dentro) => {
    const lista = [...dentro.querySelectorAll('g[role="math"]')].map((e) => e.getBoundingClientRect());
    const recorrido = document.createTreeWalker(dentro, NodeFilter.SHOW_TEXT);
    let nodo;
    while ((nodo = recorrido.nextNode())) {
      if (!nodo.textContent.trim() || nodo.parentElement.closest('style, title, desc, annotation')) continue;
      const r = document.createRange(); r.selectNodeContents(nodo);
      lista.push(...r.getClientRects());
    }
    return lista.filter((r) => r.width > 0);
  };
  const extremos = (rects) => ({ izq: Math.min(...rects.map((r) => r.left)), der: Math.max(...rects.map((r) => r.right)), arriba: Math.min(...rects.map((r) => r.top)), abajo: Math.max(...rects.map((r) => r.bottom)) });
  const forma = (g) => (g.querySelector('rect, polygon, path, circle') || falta('la forma de la caja')).getBoundingClientRect();
  const sobresale = (g) => {
    const rects = trozos(g); if (!rects.length) falta('el texto de la caja');
    const t = extremos(rects), f = forma(g);
    return Math.round(Math.max(f.left - t.izq, t.der - f.right));
  };
  const alfa = (color) => {
    if (!color || color === 'none' || color === 'transparent') return 0;
    const m = /^rgba?\\(([^)]+)\\)$/.exec(color);
    if (m) { const v = m[1].split(/[,/]/); return v.length > 3 ? parseFloat(v[3]) : 1; }
    const n = /\\/\\s*([\\d.]+)\\s*\\)$/.exec(color);
    return n ? parseFloat(n[1]) : 1;
  };
`;
const MEDICIONES = {
  // El mismo texto sin fórmula (A) y con ella (B): B debería partirse igual y
  // no salirse de su caja.
  formulaSinPartir: `(svg) => {
    const a = Math.round(caja(svg, 'A').getBBox().width), b = Math.round(caja(svg, 'B').getBBox().width);
    if (!a || !b) falta('el ancho de las cajas');
    const fuera = sobresale(caja(svg, 'B'));
    return { sigue: b > a * 1.5 || fuera > 1, detalle: 'caja sin fórmula ' + a + ' px, con fórmula ' + b + ' px' + (fuera > 1 ? ', y el texto se sale ' + fuera + ' px' : '') };
  }`,
  // Con un <br>, «First line» y «Second line» tienen que quedar en líneas
  // distintas. Se mira dónde cae cada texto, no el alto del rótulo: una
  // fórmula en su propia línea también lo hace crecer.
  saltoConFormula: `(svg) => {
    const dentro = caja(svg, 'A');
    const arriba = (texto) => {
      const recorrido = document.createTreeWalker(dentro, NodeFilter.SHOW_TEXT);
      let nodo;
      while ((nodo = recorrido.nextNode())) {
        const i = nodo.textContent.indexOf(texto);
        if (i >= 0) { const r = document.createRange(); r.setStart(nodo, i); r.setEnd(nodo, i + texto.length); return r.getBoundingClientRect(); }
      }
      return falta('el texto «' + texto + '»');
    };
    const a = arriba('First'), b = arriba('Second');
    const separados = b.top - a.top > a.height / 2;
    return { sigue: !separados, detalle: separados ? 'las dos líneas quedan una debajo de otra' : 'las dos líneas quedan en la misma fila' };
  }`,
  // En HTML, algún bloque que envuelve el texto del rótulo tiene que tener fondo
  // opaco. Los elementos en línea no cuentan: su fondo no se pinta detrás de los
  // bloques que llevan dentro (es justo el fallo: el span del rótulo tiene el
  // color, pero la fórmula va en bloques). Como texto SVG, el fondo es un
  // rectángulo opaco que cubre el rótulo entero y se pinta después de la línea.
  fondoRotuloFormula: `(svg) => {
    const rotulo = [...svg.querySelectorAll('g.edgeLabel')].find((g) => /Ratio/.test(g.textContent)) || falta('el rótulo');
    const fo = rotulo.querySelector('foreignObject');
    let opaco = false;
    if (fo) {
      const recorrido = document.createTreeWalker(fo, NodeFilter.SHOW_TEXT);
      let nodo;
      while ((nodo = recorrido.nextNode()) && !/Ratio/.test(nodo.textContent));
      for (let e = nodo && nodo.parentElement; e && e !== fo; e = e.parentElement) {
        const estilo = getComputedStyle(e);
        if (estilo.display !== 'inline' && alfa(estilo.backgroundColor) >= 0.99) { opaco = true; break; }
      }
    } else {
      const linea = svg.querySelector('.edgePaths path, path.flowchart-link') || falta('la línea');
      const t = extremos(trozos(rotulo));
      opaco = [...rotulo.querySelectorAll('rect')].some((r) => {
        const estilo = getComputedStyle(r), f = r.getBoundingClientRect();
        return alfa(estilo.fill) * parseFloat(estilo.fillOpacity) * parseFloat(estilo.opacity) >= 0.99
          && f.left <= t.izq + 1 && f.right >= t.der - 1 && f.top <= t.arriba + 1 && f.bottom >= t.abajo - 1
          && Boolean(linea.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
    }
    return { sigue: !opaco, detalle: opaco ? 'el texto tiene fondo opaco' : 'ningún fondo opaco bajo el texto' };
  }`,
  // El texto de la caja, más ancho que el ancho máximo, tiene que partirse en
  // varias líneas en vez de quedar en una sola y cortado.
  rotuloSinPartir: `(svg) => {
    const g = caja(svg, 'A');
    const fo = g.querySelector('foreignObject');
    if (!fo) {
      const fuera = sobresale(g), lineas = new Set(trozos(g).map((r) => Math.round(r.top))).size;
      return { sigue: fuera > 1 || lineas < 2, detalle: fuera > 1 ? 'el texto se sale ' + fuera + ' px de la caja' : 'el texto se reparte en ' + lineas + (lineas === 1 ? ' línea' : ' líneas') };
    }
    const div = fo.querySelector('div') || falta('el rótulo');
    const cortado = getComputedStyle(div).whiteSpace === 'nowrap' && div.scrollWidth > parseFloat(fo.getAttribute('width')) + 1;
    return { sigue: cortado, detalle: cortado ? 'el texto queda en una línea y cortado (' + div.scrollWidth + ' px en un hueco de ' + Math.round(parseFloat(fo.getAttribute('width'))) + ')' : 'el texto se reparte en varias líneas' };
  }`,
};

// Complemento de fórmulas de Mermaid 13 en adelante, empaquetado para el
// navegador. Devuelve su carpeta, o null si esa versión no lo necesita.
const ejecutar = promisify(execFile);
let avisoComplemento = '';
async function prepararComplemento() {
  if (!(parseInt(version, 10) >= 13)) return null;
  const carpeta = await mkdtemp(join(tmpdir(), 'sirena-formulas-'));
  try {
    await writeFile(join(carpeta, 'package.json'), '{"private":true}');
    await writeFile(join(carpeta, 'entrada.js'), "export { math } from '@mermaid-js/plugin-math';\n");
    await ejecutar('npm', ['i', '--silent', '--ignore-scripts', '--no-audit', '--no-fund', `@mermaid-js/plugin-math@${version}`, `@mermaid-js/core@${version}`, 'esbuild@0.28.2'], { cwd: carpeta });
    await ejecutar(join(carpeta, 'node_modules', '.bin', 'esbuild'), ['entrada.js', '--bundle', '--format=esm', '--splitting', '--minify', '--outdir=salida', '--log-level=error'], { cwd: carpeta });
    avisoComplemento = `Desde Mermaid 13, las fórmulas necesitan el complemento \`@mermaid-js/plugin-math\`. La tabla está hecha con él (${version}). **Antes de publicar Sirena con esta versión hay que incluirlo**: sin él, las fórmulas salen como código \`$$…$$\`, y \`scripts/actualizar-mermaid.sh\` no lo trae.`;
  } catch (error) {
    avisoComplemento = `No se pudo preparar \`@mermaid-js/plugin-math@${version}\`, el complemento que dibuja las fórmulas desde Mermaid 13, y los fallos con fórmula han quedado sin medir: ${String(error.stderr || error.message).trim().split('\n')[0]}`;
  }
  return carpeta;
}
const carpetaComplemento = await prepararComplemento();

const TIPOS = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript' };
const servidor = createServer(async (peticion, respuesta) => {
  const ruta = decodeURIComponent(new URL(peticion.url, 'http://x').pathname);
  if (ruta === '/') {
    respuesta.writeHead(200, { 'content-type': 'text/html' });
    respuesta.end('<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff"></body>');
    return;
  }
  const delComplemento = carpetaComplemento && ruta.startsWith('/complemento/');
  const raizRuta = delComplemento ? join(carpetaComplemento, 'salida') : carpetaMermaid;
  const archivo = normalize(join(raizRuta, ruta.replace(/^\/(mermaid|complemento)\//, '')));
  if (!(delComplemento || ruta.startsWith('/mermaid/')) || !archivo.startsWith(raizRuta)) {
    respuesta.writeHead(404).end();
    return;
  }
  try {
    const contenido = await readFile(archivo);
    respuesta.writeHead(200, { 'content-type': TIPOS[extname(archivo)] || 'application/octet-stream' });
    respuesta.end(contenido);
  } catch (_) {
    respuesta.writeHead(404).end();
  }
});
await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
const base = `http://127.0.0.1:${servidor.address().port}`;

async function estadoIncidencia(numero) {
  try {
    const cabeceras = { accept: 'application/vnd.github+json' };
    if (process.env.GH_TOKEN) cabeceras.authorization = `Bearer ${process.env.GH_TOKEN}`;
    const r = await fetch(`https://api.github.com/repos/mermaid-js/mermaid/issues/${numero}`, { headers: cabeceras });
    if (!r.ok) return `#${numero} (sin datos)`;
    const d = await r.json();
    const versiones = (d.labels || []).map((l) => l.name).filter((n) => /^v?\d+\.\d+/.test(n));
    const estado = d.state === 'closed' ? `cerrada el ${d.closed_at.slice(0, 10)}` : 'abierta';
    return `#${numero} ${estado}${versiones.length ? ` (${versiones.join(', ')})` : ''}`;
  } catch (_) {
    return `#${numero} (sin datos)`;
  }
}

const { chromium } = await import('playwright');
// Un navegador por escala de pantalla, abierto la primera vez que hace falta.
const navegadores = new Map();
async function paginaA(escala) {
  if (!navegadores.has(escala)) {
    const navegador = await chromium.launch(escala === 1 ? {} : { args: [`--force-device-scale-factor=${escala}`] });
    const pagina = await navegador.newPage({ viewport: { width: 1200, height: 900 } });
    await pagina.goto(base + '/');
    await pagina.evaluate(async (conComplemento) => {
      const { default: mermaid } = await import('/mermaid/mermaid.esm.min.mjs');
      if (conComplemento) {
        const { math } = await import('/complemento/entrada.js');
        await mermaid.registerPlugins([math]);
      }
      mermaid.initialize({ startOnLoad: false });
      window.dibujar = async (id, codigo) => {
        document.body.innerHTML = '';
        const { svg } = await mermaid.render(id, codigo);
        document.body.innerHTML = svg;
        const dibujo = document.body.querySelector('svg');
        // Sin la fórmula dibujada, el ejemplo no prueba nada.
        if (codigo.includes('$$') && (dibujo.textContent.includes('$$') || !dibujo.querySelector('.katex, math, [role="math"]'))) {
          throw new Error('la fórmula del ejemplo no se ha dibujado');
        }
        return dibujo;
      };
    }, Boolean(carpetaComplemento) && existsSync(join(carpetaComplemento, 'salida', 'entrada.js')));
    navegadores.set(escala, { navegador, pagina });
  }
  return navegadores.get(escala).pagina;
}
const filas = [];
try {
  for (const parche of parches) {
    const medir = async (id, codigo, escala) => (await paginaA(escala)).evaluate(async ({ id, codigo, medir }) => {
      const svg = await window.dibujar(id, codigo);
      // eslint-disable-next-line no-eval
      return (0, eval)(medir)(svg);
    }, { id, codigo, medir: `(() => { ${AYUDAS} return ${MEDICIONES[parche.comprobacion]}; })()` });
    let resultado;
    try {
      // El control es el mismo caso sin la causa del fallo: si también da
      // fallo, la medición no vale para esta versión y no se puede fiar.
      const control = await medir('c-' + parche.clave, parche.control, 1);
      resultado = control.sigue
        ? { sigue: null, detalle: 'la medición no vale para esta versión: el ejemplo de control también da fallo (' + control.detalle + ')' }
        : await medir('p-' + parche.clave, parche.codigo, parche.escala || 1);
    } catch (error) {
      resultado = { sigue: null, detalle: 'no se pudo medir: ' + String(error.message || error).split('\n')[0].replace(/^page\.evaluate: (Error: )?/, '') };
    }
    const incidencias = [];
    for (const n of parche.incidencias) incidencias.push(await estadoIncidencia(n));
    filas.push({ parche, resultado, incidencias });
  }
} finally {
  for (const { navegador } of navegadores.values()) await navegador.close();
  servidor.close();
  if (carpetaComplemento) await rm(carpetaComplemento, { recursive: true, force: true });
}

const funciones = (p) => p.funciones.map((f) => '`' + f + '`').join(', ') + (p.nota ? ` (${p.nota})` : '');
const lineas = [
  `| Fallo | Parche de Sirena | Incidencias de Mermaid | En Mermaid ${version} | Qué hacer |`,
  '|---|---|---|---|---|',
];
for (const { parche, resultado, incidencias } of filas) {
  const enVersion = resultado.sigue === null ? `⚠️ ${resultado.detalle}` : `${resultado.sigue ? 'sigue' : '**corregido**'}: ${resultado.detalle}`;
  const hacer = resultado.sigue === null ? 'Comprobar a mano' : resultado.sigue ? 'Mantener el parche' : `**Quitar ${funciones(parche)}** y probar el ejemplo`;
  lineas.push(`| ${parche.fallo} | ${funciones(parche)} (ADR ${parche.adr}) | ${incidencias.join('<br>')} | ${enVersion} | ${hacer} |`);
}
if (avisoComplemento) lineas.push('', avisoComplemento);
console.log(lineas.join('\n'));
