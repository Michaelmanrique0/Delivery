let pedidos = [];
let mapa = null;
let marcadores = [];
let rutaLayer = null;
let mapaAjustado = false;
/** Evita repetir el mismo aviso de ubicaciones cercanas en cada refresco del mapa. */
let firmaUltimoAvisoUbicacionesCercanas = '';
/** Debounce y cancelación para cálculo de ruta. */
let rutaRedrawTimer = null;
let rutaAbortController = null;
let nextPedidoId = 1;
let vistaPedidosActual = 'pendientes';
let vistaPedidosSeleccionadaManual = false;
let enrutarTrasNotificacionPendiente = null;
let segundoTelTrasNotificacionPendiente = null;
const TELEFONO_SOPORTE = '3213153165';
/** Pedidos en este dispositivo (sin login). */
const CACHE_PEDIDOS_KEY = 'cachePedidos_v1';
/** Misma clave que antes; datos por usuario vivían en `cachePedidos_v1_<uuid>`. */
const CACHE_PEDIDOS_LEGACY_KEY = 'cachePedidos_v1';

/** Token legacy (una sola clave); se migra a token por usuario. */
const AUTH_TOKEN_LEGACY_KEY = 'deliveryAuthToken';
/** Usuario cuya sesión está activa en esta pestaña/navegador. */
const AUTH_ACTIVE_USER_KEY = 'deliveryAuthActiveUserId';
/** Usuario de ESTA pestaña: al recargar no debe saltar al de otra cuenta. */
const AUTH_TAB_USER_SESSION_KEY = 'deliveryAuthTabUserId';
/** Id del usuario dueño del token activo (redundante con AUTH_ACTIVE_USER_KEY). */
const AUTH_USER_ID_KEY = 'deliveryAuthUserId';
/** Copia local de la sesión para entrar sin internet. */
const SESION_USUARIO_CACHE_KEY = 'deliverySesionUsuario_v1';

function authTokenStorageKey(userId) {
  return `deliveryAuthToken_${userId}`;
}
/** Pestaña auth guardada al recargar: `login` | `registro` (solo sessionStorage). */
const AUTH_TAB_SESSION_KEY = 'deliveryAuthTab';
/** Vista principal de la app tras recargar la pestaña (solo admin: usuarios y roles). */
const VISTA_APP_SESSION_KEY = 'deliveryVistaApp';
/** Usuario admin que abrió la vista guardada en sessionStorage. */
const VISTA_APP_USER_SESSION_KEY = 'deliveryVistaAppUserId';
const VISTA_APP_USUARIOS_ROLES = 'usuarios-roles';
const VISTA_APP_HISTORIAL_ENTREGAS = 'historial-entregas';
const HISTORIAL_ENTREGAS_CACHE_KEY = 'deliveryHistorialEntregas_v1';
const HISTORIAL_RETENCION_CACHE_KEY = 'deliveryHistorialRetencionDias_v1';
const HISTORIAL_RETENCION_DEFAULT_DIAS = 30;
/** Mismo id que el `<style>` inyectado en `index.html` antes del primer pintado. */
const PRE_RESTORE_USUARIOS_ROLES_STYLE_ID = 'preRestoreUsuariosRolesStyle';
let sesionUsuario = null;
let syncRemotoTimer = null;
/** Evita que un sync viejo pise cambios más recientes o que un refresh borre lo local. */
let syncPedidosEnCurso = false;
let syncPedidosRepetir = false;
let reintentosStalePedidos = 0;
const PEDIDOS_SYNC_PENDING_KEY = 'deliveryPedidosSyncPending_v1';
const PEDIDOS_REV_KEY = 'deliveryPedidosRev_v1';
const RUTA_REV_KEY = 'deliveryRutaRev_v1';
/** Revisión local monotónica: evita que un PUT viejo gane a uno nuevo. */
let pedidosLocalRev = 0;
let pedidosCatalogRev = 0;
let rutaLocalRev = 0;
/** Lista de mensajeros para asignación (solo admin). */
let listaMensajerosCache = [];
const TIENDA_DEFAULT_ID = 'tienda-principal';
let catalogoTiendas = [{ id: TIENDA_DEFAULT_ID, nombre: 'Tienda principal' }];
let tiendaActivaId = TIENDA_DEFAULT_ID;
/** Sube cuando el usuario elige tienda. Una respuesta vieja de /api/tiendas no puede revertirla. */
let generacionTiendaActiva = 0;
/** Sube al guardar pedidos. Un GET iniciado antes no puede borrar lo recién cargado. */
let pedidosGeneracion = 0;

function esSesionAdmin() {
  return !!sesionUsuario && sesionUsuario.role === 'admin';
}

function esSesionMensajero() {
  return !!sesionUsuario && sesionUsuario.role === 'mensajero';
}

/** Mensajero autorizado por admin a revisar/editar el valor del pedido. */
function mensajeroPuedeModificarValorPedido() {
  return esSesionMensajero() && !!sesionUsuario?.puedeModificarValor;
}

function idTiendaPedido(pedido) {
  const id = String(pedido?.tiendaId || '').trim();
  return id || TIENDA_DEFAULT_ID;
}

function pedidosDeTiendaActiva() {
  const tid = String(tiendaActivaId || TIENDA_DEFAULT_ID);
  return pedidos.filter((p) => idTiendaPedido(p) === tid);
}

/** El mensajero ve todos sus pedidos asignados. El admin sigue viendo solo la tienda activa. */
function pedidosVistaOperacion() {
  if (esSesionMensajero()) return pedidos.slice();
  return pedidosDeTiendaActiva();
}

function agruparItemsPedidoPorTienda(items) {
  const grupos = [];
  const porId = new Map();
  for (const item of items || []) {
    const pedido = item && item.pedido ? item.pedido : item;
    if (!pedido) continue;
    const tid = idTiendaPedido(pedido);
    if (!porId.has(tid)) {
      const grupo = { id: tid, nombre: nombreTiendaDePedido(pedido), items: [] };
      porId.set(tid, grupo);
      grupos.push(grupo);
    }
    porId.get(tid).items.push(item);
  }
  return grupos;
}

function agruparItemsConsecutivosPorTienda(items) {
  const grupos = [];
  for (const item of items || []) {
    const pedido = item && item.pedido ? item.pedido : item;
    if (!pedido) continue;
    const tid = idTiendaPedido(pedido);
    const ultimo = grupos[grupos.length - 1];
    if (!ultimo || ultimo.id !== tid) {
      grupos.push({ id: tid, nombre: nombreTiendaDePedido(pedido), items: [item] });
    } else {
      ultimo.items.push(item);
    }
  }
  return grupos;
}

const COLORES_TIENDA = [
  '#2563eb',
  '#dc2626',
  '#059669',
  '#d97706',
  '#7c3aed',
  '#db2777',
  '#0891b2',
  '#4f46e5',
  '#65a30d',
  '#ea580c',
];

function normalizarColorTienda(raw) {
  const color = String(raw || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : '';
}

function colorTienda(tiendaId) {
  const tid = String(tiendaId || '').trim();
  const tienda = catalogoTiendas.find((t) => String(t.id) === tid);
  const guardado = normalizarColorTienda(tienda && tienda.color);
  if (guardado) return guardado;
  const ix = Math.max(0, catalogoTiendas.findIndex((t) => String(t.id) === tid));
  return COLORES_TIENDA[ix % COLORES_TIENDA.length];
}

function colorTextoSobreTienda(color) {
  const hex = normalizarColorTienda(color) || '#2563eb';
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const luz = (r * 299 + g * 587 + b * 114) / 1000;
  return luz > 160 ? '#111827' : '#ffffff';
}

function clavePedido(pedido) {
  const id = pedido && pedido.id != null ? Number(pedido.id) : NaN;
  if (!Number.isFinite(id) || id <= 0) return '';
  return `${idTiendaPedido(pedido)}::${id}`;
}

function idAlmacenPedido(pedido) {
  const sid = Number(pedido && pedido.storageId);
  if (Number.isFinite(sid) && sid > 0) return sid;
  const id = Number(pedido && pedido.id);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

function siguienteIdAlmacen() {
  asegurarPedidosEliminadosCargados();
  let max = 0;
  for (const p of pedidos) {
    const n = idAlmacenPedido(p);
    if (n > max) max = n;
  }
  let id = max + 1;
  asegurarPedidosEliminadosCargados();
  while (pedidosEliminadosEnSesion.has(String(id))) id += 1;
  return id;
}

function asegurarIdsAlmacenPedidos(lista) {
  const arr = Array.isArray(lista) ? lista : [];
  const used = new Set();
  for (const p of arr) {
    if (!p) continue;
    let sid = Number(p.storageId);
    const legacy = Number(p.id);
    if (!Number.isFinite(sid) || sid <= 0) {
      if (
        Number.isFinite(legacy) &&
        legacy > 0 &&
        !used.has(legacy) &&
        idTiendaPedido(p) === TIENDA_DEFAULT_ID
      ) {
        sid = legacy;
      } else {
        sid = 0;
      }
    }
    if (!sid || used.has(sid)) {
      sid = 1;
      while (used.has(sid)) sid += 1;
    }
    p.storageId = sid;
    used.add(sid);
  }
  return arr;
}

function indicePedidoEnTienda(pedidoId, tiendaId) {
  const n = Number(pedidoId);
  if (!Number.isFinite(n)) return -1;
  const tid = String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID);
  const porDisplay = pedidos.findIndex((p) => Number(p.id) === n && idTiendaPedido(p) === tid);
  if (porDisplay >= 0) return porDisplay;
  return pedidos.findIndex((p) => idAlmacenPedido(p) === n && idTiendaPedido(p) === tid);
}

function indicePedidoVista(pedidoId) {
  const n = Number(pedidoId);
  if (esSesionMensajero() && Number.isFinite(n)) {
    const porAlmacen = pedidos.findIndex((p) => idAlmacenPedido(p) === n);
    if (porAlmacen >= 0) return porAlmacen;
    const coincidencias = [];
    pedidos.forEach((p, i) => {
      if (Number(p.id) === n) coincidencias.push(i);
    });
    if (coincidencias.length === 1) return coincidencias[0];
  }
  return indicePedidoEnTienda(pedidoId, tiendaActivaId);
}

function pedidoCoincideAccion(p, pedidoId, tiendaId) {
  if (!p) return false;
  const n = Number(pedidoId);
  if (!Number.isFinite(n)) return false;
  const tid = String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID);
  if (idTiendaPedido(p) !== tid) return false;
  return Number(p.id) === n || idAlmacenPedido(p) === n;
}

function pedidoVistaPorId(pedidoId) {
  const ix = indicePedidoVista(pedidoId);
  return ix >= 0 ? pedidos[ix] : null;
}

function nombreTiendaDePedido(pedido) {
  const t = tiendaPorId(idTiendaPedido(pedido));
  return (t && t.nombre) || nombreTiendaActiva();
}

function nombreTiendaActiva() {
  const t = catalogoTiendas.find((x) => String(x.id) === String(tiendaActivaId));
  return (t && t.nombre) || 'Tienda principal';
}

function tiendaPorId(tiendaId) {
  const tid = String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID);
  return catalogoTiendas.find((x) => String(x.id) === tid) || null;
}

function tiendaAvisaPorNombre(tiendaId) {
  const t = tiendaPorId(tiendaId);
  return !!(t && t.avisoPorNombre);
}

function etiquetaPedidoParaTienda(pedido) {
  const id = pedido && pedido.id != null ? pedido.id : 'N/A';
  const nombre = String(pedido?.nombre || '').trim();
  if (pedido && tiendaAvisaPorNombre(idTiendaPedido(pedido)) && nombre) {
    return `Pedido de ${nombre}`;
  }
  return `Pedido #${id}`;
}

function digitosTelefonoConfirmacionTienda(tiendaId) {
  const tid = String(tiendaId || '').trim();
  const t = tid ? catalogoTiendas.find((x) => String(x.id) === tid) || null : null;
  return String((t && t.telefonoConfirmacion) || '').replace(/\D/g, '');
}

function cargarTelefonoConfirmacionTiendaEnUI() {
  pintarListaTiendasAdmin();
}

function pintarListaTiendasAdmin() {
  const host = document.getElementById('listaTiendasAdmin');
  if (!host) return;
  host.innerHTML = catalogoTiendas.map((t) => htmlFichaTiendaAdmin(t, false)).join('');
  enlazarAccionesTiendaAdmin(host);
}

function aplicarCatalogoTiendasDesdeRespuesta(data) {
  if (Array.isArray(data && data.tiendas) && data.tiendas.length) catalogoTiendas = data.tiendas;
  if (data && data.tiendaActivaId) {
    tiendaActivaId = String(data.tiendaActivaId);
    recordarEleccionTiendaLocal(tiendaActivaId, data.tiendaActivaAt || Date.now());
  }
  if (!catalogoTiendas.some((t) => String(t.id) === String(tiendaActivaId))) {
    tiendaActivaId = catalogoTiendas[0] ? String(catalogoTiendas[0].id) : TIENDA_DEFAULT_ID;
  }
  actualizarTextoCabeceraUsuario();
  pintarListaTiendasAdmin();
  pintarListaTiendasCambio();
  guardarCatalogoTiendasLocal();
  renderPedidos();
  actualizarMarcadores();
}

async function guardarTiendaAdminDesdeCard(card, id) {
  if (!esSesionAdmin() || !card || !id) return;
  const err = errorUiTiendaAdmin(card);
  if (err) err.textContent = '';
  const nombre = String(card.querySelector('.tienda-admin-nombre')?.value || '').trim();
  const telefonoConfirmacion = String(card.querySelector('.tienda-admin-telefono')?.value || '').replace(/\D/g, '');
  if (nombre.length < 2) {
    if (err) err.textContent = 'El nombre de la tienda debe tener al menos 2 caracteres.';
    return;
  }
  if (telefonoConfirmacion && (telefonoConfirmacion.length < 10 || telefonoConfirmacion.length > 15)) {
    if (err) err.textContent = 'El número debe tener entre 10 y 15 dígitos.';
    return;
  }
  try {
    const data = await apiJson(`/api/tiendas/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ nombre, telefonoConfirmacion }),
    });
    aplicarCatalogoTiendasDesdeRespuesta(data);
    mostrarToast(`Tienda «${nombre}» actualizada.`, 'success');
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
  }
}

function abrirFormaAvisoTienda(id) {
  if (!esSesionAdmin() || !id) return;
  const t = tiendaPorId(id);
  const nombre = (t && t.nombre) || 'esta tienda';
  const actual = t && t.avisoPorNombre ? 'por nombre del cliente' : 'por número de pedido';
  mostrarModalDecision({
    titulo: 'Forma de aviso a la tienda',
    texto:
      `Tienda «${nombre}». Ahora avisa ${actual}.\n\n` +
      'Por nombre, el entregado y los problemas del envío dirán «Pedido de» y el nombre del cliente, con el pago, los productos y el resto del mensaje.',
    textoConfirmar: 'Por nombre del cliente',
    textoSecundario: 'Por número de pedido',
    textoCancelar: 'Cerrar',
    mostrarSecundario: true,
    claseConfirmar: 'btn-primary',
    claseSecundario: 'btn-info',
    onConfirmar: () => {
      void guardarFormaAvisoTienda(id, true);
    },
    onSecundario: () => {
      void guardarFormaAvisoTienda(id, false);
    },
    onCancelar: () => {},
  });
}

async function guardarFormaAvisoTienda(id, avisoPorNombre) {
  if (!esSesionAdmin() || !id) return;
  const t = tiendaPorId(id);
  if (!t) return;
  try {
    const data = await apiJson(`/api/tiendas/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        nombre: t.nombre,
        telefonoConfirmacion: t.telefonoConfirmacion || '',
        avisoPorNombre: !!avisoPorNombre,
      }),
    });
    aplicarCatalogoTiendasDesdeRespuesta(data);
    mostrarToast(
      avisoPorNombre
        ? `«${t.nombre}» avisará por el nombre del cliente.`
        : `«${t.nombre}» avisará por el número de pedido.`,
      'success'
    );
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
  }
}

function confirmarEliminarTiendaAdmin(id) {
  const t = tiendaPorId(id);
  const nombre = (t && t.nombre) || 'esta tienda';
  mostrarModalDecision({
    titulo: 'Eliminar tienda',
    texto: `¿Eliminar «${nombre}»? Los pedidos de esa tienda dejarán de verse en el listado. Debe quedar al menos una tienda.`,
    textoConfirmar: 'Eliminar',
    textoCancelar: 'Cancelar',
    claseConfirmar: 'btn-danger',
    mostrarSecundario: false,
    onConfirmar: () => {
      void eliminarTiendaAdmin(id);
    },
    onCancelar: () => {},
  });
}

async function eliminarTiendaAdmin(id) {
  if (!esSesionAdmin() || !id) return;
  const err =
    document.getElementById('cambiarTiendaError') &&
    document.getElementById('modalCambiarTienda')?.style.display === 'flex'
      ? document.getElementById('cambiarTiendaError')
      : document.getElementById('configTiendaConfirmacionError');
  if (err) err.textContent = '';
  try {
    const data = await apiJson(`/api/tiendas/${encodeURIComponent(id)}`, { method: 'DELETE' });
    aplicarCatalogoTiendasDesdeRespuesta(data);
    mostrarToast('Tienda eliminada.', 'success');
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
  }
}

function actualizarTextoCabeceraUsuario() {
  const el = document.getElementById('appHeaderUsuario');
  if (!el || !sesionUsuario) return;
  const rol = sesionUsuario.role === 'admin' ? 'Administrador' : 'Mensajero';
  if (esSesionMensajero()) {
    el.textContent = `${sesionUsuario.username} · ${rol}`;
    return;
  }
  el.textContent = `${sesionUsuario.username} · ${rol} · ${nombreTiendaActiva()}`;
}

function fijarTiendaActivaLocal(id, tiendas) {
  generacionTiendaActiva += 1;
  if (Array.isArray(tiendas) && tiendas.length) catalogoTiendas = tiendas;
  tiendaActivaId = String(id || TIENDA_DEFAULT_ID);
  guardarCatalogoTiendasLocal();
  actualizarTextoCabeceraUsuario();
}

async function cargarTiendasDesdeApi() {
  const genAlIniciar = generacionTiendaActiva;
  const data = await apiJson('/api/tiendas', { method: 'GET' });
  const tiendas = Array.isArray(data.tiendas) && data.tiendas.length
    ? data.tiendas
    : [{ id: TIENDA_DEFAULT_ID, nombre: 'Tienda principal' }];
  if (genAlIniciar !== generacionTiendaActiva) {
    catalogoTiendas = tiendas;
    guardarCatalogoTiendasLocal();
    return data;
  }
  catalogoTiendas = tiendas;
  const servidorId = String(data.tiendaActivaId || catalogoTiendas[0].id);
  const servidorAt = Number(data.tiendaActivaAt) || 0;
  const elegida = leerEleccionTiendaLocal();
  const localGana =
    elegida &&
    tiendaEstaEnCatalogo(elegida.id) &&
    elegida.id !== servidorId &&
    (!servidorAt || elegida.at >= servidorAt);
  tiendaActivaId = localGana ? elegida.id : servidorId;
  if (!tiendaEstaEnCatalogo(tiendaActivaId)) {
    tiendaActivaId = catalogoTiendas[0] ? String(catalogoTiendas[0].id) : TIENDA_DEFAULT_ID;
  }
  if (localGana) {
    recordarEleccionTiendaLocal(tiendaActivaId, elegida.at);
    if (appEstaOnline()) {
      void apiJson('/api/tiendas/activa', {
        method: 'PUT',
        body: JSON.stringify({ id: tiendaActivaId }),
      }).catch((e) => console.error(e));
    }
  } else {
    recordarEleccionTiendaLocal(tiendaActivaId, servidorAt || Date.now());
  }
  guardarCatalogoTiendasLocal();
  actualizarTextoCabeceraUsuario();
  return data;
}

function claveCacheTiendas() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryTiendas_v1_${uid}`;
}

function claveEleccionTiendaLocal() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryTiendaElegida_v1_${uid}`;
}

function leerEleccionTiendaLocal() {
  try {
    const raw = localStorage.getItem(claveEleccionTiendaLocal());
    if (!raw) return null;
    const data = JSON.parse(raw);
    const id = String(data && data.id ? data.id : '').trim();
    if (!id) return null;
    return { id, at: Number(data.at) || 0 };
  } catch (_e) {
    return null;
  }
}

function recordarEleccionTiendaLocal(id, at) {
  const tid = String(id || '').trim();
  if (!tid) return;
  try {
    localStorage.setItem(
      claveEleccionTiendaLocal(),
      JSON.stringify({ id: tid, at: Number(at) || Date.now() })
    );
  } catch (_e) {}
}

function tiendaEstaEnCatalogo(id) {
  const tid = String(id || '').trim();
  return !!tid && catalogoTiendas.some((t) => String(t.id) === tid);
}

function guardarCatalogoTiendasLocal() {
  try {
    localStorage.setItem(
      claveCacheTiendas(),
      JSON.stringify({ tiendas: catalogoTiendas, tiendaActivaId })
    );
  } catch (_e) {}
}

function cargarCatalogoTiendasLocal() {
  try {
    const raw = localStorage.getItem(claveCacheTiendas());
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (!Array.isArray(data.tiendas) || !data.tiendas.length) return false;
    catalogoTiendas = data.tiendas;
    const elegida = leerEleccionTiendaLocal();
    if (elegida && tiendaEstaEnCatalogo(elegida.id)) tiendaActivaId = elegida.id;
    else if (data.tiendaActivaId) tiendaActivaId = String(data.tiendaActivaId);
    return true;
  } catch (_e) {
    return false;
  }
}

function cerrarModalCambiarTienda() {
  const modal = document.getElementById('modalCambiarTienda');
  if (modal) modal.style.display = 'none';
}

function errorUiTiendaAdmin(card) {
  if (card && card.closest && card.closest('#modalCambiarTienda')) {
    return document.getElementById('cambiarTiendaError');
  }
  return document.getElementById('configTiendaConfirmacionError');
}

function enlazarAccionesTiendaAdmin(host) {
  if (!host) return;
  host.querySelectorAll('.tienda-admin-card').forEach((card) => {
    const id = card.getAttribute('data-tienda-id');
    const btnG = card.querySelector('.tienda-admin-guardar');
    const btnA = card.querySelector('.tienda-admin-aviso');
    const btnE = card.querySelector('.tienda-admin-eliminar');
    if (btnG) {
      btnG.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void guardarTiendaAdminDesdeCard(card, id);
      });
    }
    if (btnA) {
      btnA.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        abrirFormaAvisoTienda(id);
      });
    }
    if (btnE && !btnE.disabled) {
      btnE.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        confirmarEliminarTiendaAdmin(id);
      });
    }
  });
}

function htmlFichaTiendaAdmin(t, conRadio) {
  const id = String(t.id);
  const tel = String(t.telefonoConfirmacion || '').replace(/\D/g, '');
  const activa = id === String(tiendaActivaId);
  const puedeBorrar = catalogoTiendas.length > 1;
  const checked = activa ? ' checked' : '';
  const radio = conRadio
    ? (
      '<label class="tienda-opcion-radio tienda-opcion-radio--en-ficha">' +
      `<input type="radio" name="tiendaActivaOpcion" value="${escapeHtmlAttr(id)}"${checked}>` +
      `<span>${activa ? 'En uso ahora' : 'Usar esta tienda'}</span>` +
      '</label>'
    )
    : (activa ? '<span class="config-notificacion-ayuda" style="margin:0;">En uso ahora</span>' : '');
  return (
    `<article class="tienda-admin-card" data-tienda-id="${escapeHtmlAttr(id)}">` +
    radio +
    `<div class="tienda-admin-card-campos">` +
    `<label>Nombre` +
    `<input type="text" class="ui-input tienda-admin-nombre" maxlength="80" value="${escapeHtmlAttr(t.nombre || '')}" autocomplete="off">` +
    `</label>` +
    `<label>WhatsApp de confirmación` +
    `<input type="text" class="ui-input tienda-admin-telefono" inputmode="numeric" maxlength="15" value="${escapeHtmlAttr(tel)}" placeholder="10 dígitos" autocomplete="off">` +
    `</label>` +
    `</div>` +
    `<p class="tienda-admin-aviso-modo"><span class="tienda-color-punto" style="background:${escapeHtmlAttr(colorTienda(id))}"></span> Color en el mapa</p>` +
    `<p class="tienda-admin-aviso-modo">Aviso a la tienda: ${t.avisoPorNombre ? 'por nombre del cliente' : 'por número de pedido'}</p>` +
    `<div class="tienda-admin-card-acciones">` +
    `<button type="button" class="btn-primary rounded-2xl tienda-admin-guardar">${uiIcon('square-pen')} Guardar</button>` +
    `<button type="button" class="btn-info rounded-2xl tienda-admin-aviso">${uiIcon('megaphone')} Forma de aviso</button>` +
    `<button type="button" class="btn-danger rounded-2xl tienda-admin-eliminar"${puedeBorrar ? '' : ' disabled'}>${uiIcon('x')} Eliminar</button>` +
    `</div>` +
    `</article>`
  );
}

function pintarListaTiendasCambio() {
  const host = document.getElementById('listaTiendasCambio');
  if (!host) return;
  if (esSesionAdmin()) {
    host.classList.add('lista-tiendas-cambio--admin');
    host.innerHTML = catalogoTiendas.map((t) => htmlFichaTiendaAdmin(t, true)).join('');
    enlazarAccionesTiendaAdmin(host);
    return;
  }
  host.classList.remove('lista-tiendas-cambio--admin');
  host.innerHTML = catalogoTiendas
    .map((t) => {
      const id = String(t.id);
      const checked = id === String(tiendaActivaId) ? ' checked' : '';
      return (
        '<label class="config-check tienda-opcion-radio">' +
        `<input type="radio" name="tiendaActivaOpcion" value="${escapeHtmlAttr(id)}"${checked}>` +
        `<span class="tienda-color-punto" style="background:${escapeHtmlAttr(colorTienda(id))}"></span>` +
        `<span>${escapeHtmlTexto(t.nombre || 'Tienda')}</span>` +
        '</label>'
      );
    })
    .join('');
}

function abrirModalCambiarTienda() {
  cerrarMenuUsuario();
  if (!esSesionAdmin()) return;
  const modal = document.getElementById('modalCambiarTienda');
  if (!modal) return;
  const adminWrap = document.getElementById('bloqueNuevaTiendaAdmin');
  if (adminWrap) adminWrap.style.display = esSesionAdmin() ? '' : 'none';
  const err = document.getElementById('cambiarTiendaError');
  if (err) err.textContent = '';
  pintarListaTiendasCambio();
  modal.style.display = 'flex';
}

async function crearTiendaDesdeUI() {
  const input = document.getElementById('inputNuevaTiendaNombre');
  const inputTel = document.getElementById('inputNuevaTiendaTelefono');
  const err = document.getElementById('cambiarTiendaError');
  if (err) err.textContent = '';
  const nombre = input ? String(input.value || '').trim() : '';
  if (nombre.length < 2) {
    if (err) err.textContent = 'Escribe un nombre de tienda (mínimo 2 caracteres).';
    return;
  }
  const telefonoConfirmacion = String(inputTel ? inputTel.value : '').replace(/\D/g, '');
  if (telefonoConfirmacion && (telefonoConfirmacion.length < 10 || telefonoConfirmacion.length > 15)) {
    if (err) err.textContent = 'El número de confirmación debe tener entre 10 y 15 dígitos.';
    return;
  }
  try {
    const data = await apiJson('/api/tiendas', {
      method: 'POST',
      body: JSON.stringify({ nombre, telefonoConfirmacion }),
    });
    fijarTiendaActivaLocal(
      data.tiendaActivaId || data.tienda?.id || tiendaActivaId,
      Array.isArray(data.tiendas) ? data.tiendas : catalogoTiendas
    );
    recordarEleccionTiendaLocal(tiendaActivaId, data.tiendaActivaAt || Date.now());
    if (input) input.value = '';
    if (inputTel) inputTel.value = '';
    pintarListaTiendasCambio();
    cargarTelefonoConfirmacionTiendaEnUI();
    renderPedidos();
    actualizarMarcadores();
    mostrarToast(`Tienda creada. Ahora trabajas en ${nombreTiendaActiva()}.`, 'success');
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
  }
}

async function confirmarCambioTienda() {
  const err = document.getElementById('cambiarTiendaError');
  if (err) err.textContent = '';
  const elegido = document.querySelector('input[name="tiendaActivaOpcion"]:checked');
  const id = elegido ? String(elegido.value || '').trim() : '';
  if (!id) {
    if (err) err.textContent = 'Elige una tienda.';
    return;
  }
  if (id === String(tiendaActivaId || '')) {
    cerrarModalCambiarTienda();
    return;
  }
  cerrarModalCambiarTienda();
  let avisoVisible = false;
  const avisoTimer = window.setTimeout(() => {
    avisoVisible = true;
    setAppLoadingVisible(true, 'Cambiando de tienda');
  }, 280);
  try {
    const data = await apiJson('/api/tiendas/activa', {
      method: 'PUT',
      body: JSON.stringify({ id }),
    });
    fijarTiendaActivaLocal(
      data.tiendaActivaId || id,
      Array.isArray(data.tiendas) && data.tiendas.length ? data.tiendas : catalogoTiendas
    );
    recordarEleccionTiendaLocal(tiendaActivaId, data.tiendaActivaAt || Date.now());
    renderPedidos();
    actualizarMarcadores();
    const pageHist = document.getElementById('pageHistorialEntregas');
    if (pageHist && pageHist.style.display === 'block') {
      void refrescarHistorialEntregasUI({ omitirCargaConfig: true });
    }
    cargarTelefonoConfirmacionTiendaEnUI();
    cargarMediosPagoTiendaEnUI();
    mostrarToast(`Ahora trabajas en ${nombreTiendaActiva()}.`, 'success');
  } catch (e) {
    abrirModalCambiarTienda();
    const errOtraVez = document.getElementById('cambiarTiendaError');
    if (errOtraVez) errOtraVez.textContent = String(e.message || e);
  } finally {
    window.clearTimeout(avisoTimer);
    if (avisoVisible) setAppLoadingVisible(false);
  }
}

function appEstaOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function claveSesionUsuarioCache(userId) {
  if (userId == null || userId === '') return SESION_USUARIO_CACHE_KEY;
  return `${SESION_USUARIO_CACHE_KEY}_${userId}`;
}

function payloadSesionUsuarioCache(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    puedeModificarValor: !!user.puedeModificarValor,
  };
}

function guardarSesionUsuarioCache(user) {
  try {
    if (!user || user.id == null) {
      const uid = getAuthTabUserId() || getAuthActiveUserIdFromStorage();
      if (uid) localStorage.removeItem(claveSesionUsuarioCache(uid));
      localStorage.removeItem(SESION_USUARIO_CACHE_KEY);
      return;
    }
    const payload = JSON.stringify(payloadSesionUsuarioCache(user));
    localStorage.setItem(claveSesionUsuarioCache(user.id), payload);
    localStorage.setItem(SESION_USUARIO_CACHE_KEY, payload);
  } catch (_e) {}
}

function cargarSesionUsuarioCache() {
  try {
    const uid = getAuthTabUserId() || getAuthActiveUserIdFromStorage();
    if (uid) {
      const rawUid = localStorage.getItem(claveSesionUsuarioCache(uid));
      if (rawUid) {
        const u = JSON.parse(rawUid);
        if (u && u.id != null && String(u.id) === String(uid)) return u;
      }
    }
    const raw = localStorage.getItem(SESION_USUARIO_CACHE_KEY);
    if (!raw) return null;
    const u = JSON.parse(raw);
    if (!u || u.id == null) return null;
    if (uid && String(u.id) !== String(uid)) return null;
    return u;
  } catch (_e) {
    return null;
  }
}

/** Usuario mínimo desde el JWT local (sin validar firma). Solo para no perder la sesión si /api/me falla. */
function leerUsuarioBasicoDesdeToken(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64));
    const id = json.sub != null ? json.sub : json.id;
    if (id == null) return null;
    return {
      id,
      username: json.username || 'Usuario',
      email: json.email || '',
      role: json.role === 'admin' ? 'admin' : 'mensajero',
    };
  } catch (_e) {
    return null;
  }
}

/** Restaura sesión local sin borrar el token. El cierre solo ocurre con el botón Salir. */
async function entrarConSesionLocalSiHayToken(token) {
  if (!token) return false;
  const tabId = getAuthTabUserId();
  const cachedUser = cargarSesionUsuarioCache();
  const fromJwt = leerUsuarioBasicoDesdeToken(token);
  const mismoUsuario = (a, b) => a != null && b != null && String(a) === String(b);

  if (tabId) {
    if (fromJwt && mismoUsuario(fromJwt.id, tabId)) {
      await entrarAppConSesion(
        cachedUser && mismoUsuario(cachedUser.id, tabId) ? { ...fromJwt, ...cachedUser } : fromJwt
      );
      return true;
    }
    if (cachedUser && mismoUsuario(cachedUser.id, tabId)) {
      await entrarAppConSesion(cachedUser);
      return true;
    }
    return false;
  }

  const cachedUid = getAuthUserId() || (cachedUser ? String(cachedUser.id) : '');
  if (cachedUser && cachedUid && mismoUsuario(cachedUser.id, cachedUid)) {
    await entrarAppConSesion(cachedUser);
    return true;
  }
  if (fromJwt) {
    if (cachedUser && mismoUsuario(cachedUser.id, fromJwt.id)) {
      await entrarAppConSesion({ ...fromJwt, ...cachedUser });
    } else {
      await entrarAppConSesion(fromJwt);
    }
    return true;
  }
  return false;
}

function actualizarBannerOffline() {
  const banner = document.getElementById('bannerOffline');
  if (!banner) return;
  const offline = !appEstaOnline();
  banner.style.display = offline ? 'block' : 'none';
  banner.classList.toggle('is-visible', offline);
}

function configurarSoporteOfflineApp() {
  if (configurarSoporteOfflineApp._listo) return;
  configurarSoporteOfflineApp._listo = true;
  actualizarBannerOffline();
  window.addEventListener('online', () => {
    actualizarBannerOffline();
    mostrarToast('Conexión recuperada. Sincronizando…', 'success', 4000);
    void reintentarSyncTrasRecuperarConexion();
  });
  window.addEventListener('offline', () => {
    actualizarBannerOffline();
    mostrarToast('Sin internet. Seguirás viendo los pedidos guardados aquí.', 'warning', 6000);
  });
}

async function reintentarSyncTrasRecuperarConexion() {
  if (!sesionUsuario || !appEstaOnline()) return;
  try {
    // Primero se lee el servidor: al pasar de WiFi a datos no se sube la copia vieja del aparato.
    await refrescarPedidosDesdeApi();
    if (hayPedidosSyncPendiente() && (!esSesionAdmin() || edicionPedidosEnEstaSesion)) {
      await syncPedidosAlServidor();
      await refrescarPedidosDesdeApi();
    }
    renderPedidos();
    actualizarMarcadores();
  } catch (e) {
    console.error(e);
  }
  try {
    await refrescarPaymentConfigDesdeServidor();
  } catch (_e) {}
  if (esSesionAdmin()) {
    try {
      await cargarMensajerosParaAsignacion();
    } catch (_e) {}
  }
}

function getAuthTabUserId() {
  try {
    return sessionStorage.getItem(AUTH_TAB_USER_SESSION_KEY) || '';
  } catch (_e) {
    return '';
  }
}

function setAuthTabUserId(userId) {
  try {
    if (userId != null && userId !== '') {
      sessionStorage.setItem(AUTH_TAB_USER_SESSION_KEY, String(userId));
    } else {
      sessionStorage.removeItem(AUTH_TAB_USER_SESSION_KEY);
    }
  } catch (_e) {}
}

function getAuthActiveUserIdFromStorage() {
  try {
    return localStorage.getItem(AUTH_ACTIVE_USER_KEY) || '';
  } catch (_e) {
    return '';
  }
}

function getAuthActiveUserId() {
  return getAuthTabUserId() || getAuthActiveUserIdFromStorage();
}

function getAuthToken() {
  try {
    const activeId = getAuthActiveUserId();
    if (activeId) {
      return localStorage.getItem(authTokenStorageKey(activeId)) || '';
    }
    return localStorage.getItem(AUTH_TOKEN_LEGACY_KEY) || '';
  } catch (_e) {
    return '';
  }
}

function setAuthToken(token, userId) {
  try {
    if (token && userId != null && userId !== '') {
      const uid = String(userId);
      localStorage.setItem(authTokenStorageKey(uid), token);
      localStorage.setItem(AUTH_ACTIVE_USER_KEY, uid);
      localStorage.setItem(AUTH_USER_ID_KEY, uid);
      setAuthTabUserId(uid);
      localStorage.removeItem(AUTH_TOKEN_LEGACY_KEY);
    } else {
      const tabId = getAuthTabUserId() || getAuthActiveUserIdFromStorage();
      if (tabId) localStorage.removeItem(authTokenStorageKey(tabId));
      const storedActive = getAuthActiveUserIdFromStorage();
      if (!storedActive || storedActive === tabId) {
        localStorage.removeItem(AUTH_ACTIVE_USER_KEY);
        localStorage.removeItem(AUTH_USER_ID_KEY);
      }
      setAuthTabUserId('');
      localStorage.removeItem(AUTH_TOKEN_LEGACY_KEY);
    }
  } catch (_e) {}
}

function getAuthUserId() {
  return getAuthActiveUserId();
}

function migrarTokenLegacySiHaceFalta(userId) {
  try {
    const legacy = localStorage.getItem(AUTH_TOKEN_LEGACY_KEY);
    if (!legacy || !userId) return;
    const uid = String(userId);
    if (!localStorage.getItem(authTokenStorageKey(uid))) {
      localStorage.setItem(authTokenStorageKey(uid), legacy);
    }
    localStorage.setItem(AUTH_ACTIVE_USER_KEY, uid);
    localStorage.setItem(AUTH_USER_ID_KEY, uid);
    localStorage.removeItem(AUTH_TOKEN_LEGACY_KEY);
  } catch (_e) {}
}

function getCachePedidosStorageKey() {
  const uid = sesionUsuario?.id || getAuthActiveUserId();
  if (!uid) return CACHE_PEDIDOS_KEY;
  return `${CACHE_PEDIDOS_KEY}_${uid}`;
}

function getPedidosSyncPendingKey() {
  const uid = sesionUsuario?.id || getAuthActiveUserId();
  if (!uid) return PEDIDOS_SYNC_PENDING_KEY;
  return `${PEDIDOS_SYNC_PENDING_KEY}_${uid}`;
}

function getPedidosRevKey() {
  const uid = sesionUsuario?.id || getAuthActiveUserId();
  if (!uid) return PEDIDOS_REV_KEY;
  return `${PEDIDOS_REV_KEY}_${uid}`;
}

function getPedidosCatalogRevKey() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryPedidosCatalogRev_v1_${uid}`;
}

function getPedidosBorradosServidorKey() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryPedidosBorradosServidor_v1_${uid}`;
}

function cargarPedidosCatalogRev() {
  try {
    pedidosCatalogRev = Math.max(0, Math.floor(Number(localStorage.getItem(getPedidosCatalogRevKey()) || '0') || 0));
  } catch (_e) {
    pedidosCatalogRev = 0;
  }
  return pedidosCatalogRev;
}

function guardarPedidosCatalogRev(rev) {
  const n = Math.max(0, Math.floor(Number(rev) || 0));
  pedidosCatalogRev = n;
  try {
    localStorage.setItem(getPedidosCatalogRevKey(), String(n));
  } catch (_e) {}
  return n;
}

function recordarBorradosServidor(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  asegurarPedidosEliminadosCargados();
  for (const raw of ids) {
    const id = Number(raw);
    if (Number.isFinite(id) && id > 0) pedidosEliminadosEnSesion.add(String(id));
  }
  try {
    localStorage.setItem(getPedidosBorradosServidorKey(), JSON.stringify([...pedidosEliminadosEnSesion]));
    sessionStorage.setItem(claveBorradosPedidos(), JSON.stringify([...pedidosEliminadosEnSesion]));
  } catch (_e) {}
}

function aplicarMetaCatalogoDesdeServidor(data) {
  if (!data || typeof data !== 'object') return;
  if (data.clientRevision != null) guardarPedidosCatalogRev(data.clientRevision);
  if (Array.isArray(data.deletedIds)) recordarBorradosServidor(data.deletedIds);
}

function getRutaRevKey() {
  const uid = sesionUsuario?.id || getAuthActiveUserId();
  if (!uid) return RUTA_REV_KEY;
  return `${RUTA_REV_KEY}_${uid}`;
}

function cargarRutaLocalRev() {
  try {
    rutaLocalRev = Math.max(0, Math.floor(Number(localStorage.getItem(getRutaRevKey()) || '0') || 0));
  } catch (_e) {
    rutaLocalRev = 0;
  }
  return rutaLocalRev;
}

function guardarRutaLocalRev(n) {
  rutaLocalRev = Math.max(0, Math.floor(Number(n) || 0));
  try {
    localStorage.setItem(getRutaRevKey(), String(rutaLocalRev));
  } catch (_e) {}
  return rutaLocalRev;
}

function bumpRutaLocalRev() {
  cargarRutaLocalRev();
  return guardarRutaLocalRev(rutaLocalRev + 1);
}

function claveRutaVista() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryRutaVistaRev_v1_${uid}`;
}

function claveRutaOrdenPendiente() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryRutaOrdenPendiente_v1_${uid}`;
}

function leerRutaVistaRev() {
  try {
    return Math.max(0, Math.floor(Number(localStorage.getItem(claveRutaVista()) || '0') || 0));
  } catch (_e) {
    return 0;
  }
}

function guardarRutaVistaRev(n) {
  const rev = Math.max(0, Math.floor(Number(n) || 0));
  try {
    localStorage.setItem(claveRutaVista(), String(rev));
  } catch (_e) {}
  return rev;
}

function hayRutaOrdenPendiente() {
  try {
    return localStorage.getItem(claveRutaOrdenPendiente()) === '1';
  } catch (_e) {
    return false;
  }
}

function marcarRutaOrdenPendiente() {
  if (!esSesionMensajero()) return;
  try {
    localStorage.setItem(claveRutaOrdenPendiente(), '1');
  } catch (_e) {}
}

function limpiarRutaOrdenPendiente(rev) {
  try {
    localStorage.removeItem(claveRutaOrdenPendiente());
  } catch (_e) {}
  if (Number(rev) > 0) guardarRutaVistaRev(rev);
}

function hayPedidosSyncPendiente() {
  try {
    return localStorage.getItem(getPedidosSyncPendingKey()) === '1';
  } catch (_e) {
    return false;
  }
}

function marcarPedidosSyncPendiente(pendiente) {
  try {
    const key = getPedidosSyncPendingKey();
    if (pendiente) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch (_e) {}
}

function cargarPedidosLocalRev() {
  try {
    pedidosLocalRev = Math.max(0, Math.floor(Number(localStorage.getItem(getPedidosRevKey()) || '0') || 0));
  } catch (_e) {
    pedidosLocalRev = 0;
  }
  return pedidosLocalRev;
}

function bumpPedidosLocalRev() {
  cargarPedidosLocalRev();
  pedidosLocalRev += 1;
  try {
    localStorage.setItem(getPedidosRevKey(), String(pedidosLocalRev));
  } catch (_e) {}
  return pedidosLocalRev;
}

async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const t = getAuthToken();
  if (t) headers.Authorization = `Bearer ${t}`;
  if (options.body && typeof options.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  return fetch(path, { cache: 'no-store', ...options, headers });
}

async function apiJson(path, options = {}) {
  const res = await apiFetch(path, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_e) {
    data = { error: text || 'Respuesta inválida' };
  }
  if (!res.ok) {
    const msg = (data && data.error) || res.statusText || 'Error';
    const err = new Error(msg);
    err.status = res.status;
    if (data && data.code) err.code = data.code;
    if (data && data.detail) err.detail = data.detail;
    if (data && data.lastRevision != null) err.lastRevision = data.lastRevision;
    throw err;
  }
  return data;
}

function programarSyncPedidosRemoto() {
  if (!sesionUsuario) return;
  if (!appEstaOnline()) return;
  if (syncPedidosEnCurso) {
    syncPedidosRepetir = true;
    return;
  }
  if (syncRemotoTimer) clearTimeout(syncRemotoTimer);
  syncRemotoTimer = setTimeout(() => {
    syncRemotoTimer = null;
    if (!appEstaOnline()) return;
    syncPedidosAlServidor().catch((e) => {
      console.error(e);
    });
  }, 450);
}

function hayPedidoPendienteDeServidor() {
  return (pedidos || []).some((p) => p && p.pendienteServidor && !pedidoEstaEliminado(p));
}

async function forzarSyncPedidosAhora() {
  if (!sesionUsuario || !appEstaOnline()) return;
  if (syncRemotoTimer) {
    clearTimeout(syncRemotoTimer);
    syncRemotoTimer = null;
  }
  const limite = Date.now() + 20000;
  while (Date.now() < limite) {
    if (syncPedidosEnCurso) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      continue;
    }
    if (!hayPedidosSyncPendiente() && !hayPedidoPendienteDeServidor()) return;
    await syncPedidosAlServidor();
  }
}

function flushSyncPedidosAlSalir() {
  try {
    guardarCachePedidos();
  } catch (_e) {}
  if (syncRemotoTimer) {
    clearTimeout(syncRemotoTimer);
    syncRemotoTimer = null;
  }
  if (!sesionUsuario || !appEstaOnline() || !hayPedidosSyncPendiente()) return;
  if (!edicionPedidosEnEstaSesion) return;
  try {
    const token = getAuthToken();
    if (!token) return;
    const orders = JSON.parse(JSON.stringify(pedidos || []));
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (esSesionAdmin()) {
      const revEnviada = pedidosLocalRev || cargarPedidosLocalRev();
      const catalogRevEnviada = pedidosCatalogRev || cargarPedidosCatalogRev();
      const body = JSON.stringify({
        orders: filtrarPedidosEliminados(orders),
        orderIndex: filtrarPedidosEliminados(orders).map((p) => idAlmacenPedido(p)),
        clientRevision: revEnviada,
        catalogRevision: catalogRevEnviada,
        clientUpdatedAt: leerEdicionLocalPedidos(),
      });
      void fetch('/api/orders', {
        method: 'PUT',
        headers,
        body,
        keepalive: true,
        credentials: 'same-origin',
      })
        .then((r) => {
          const revAhora = pedidosLocalRev || cargarPedidosLocalRev();
          if (r && r.ok && revEnviada === revAhora) marcarPedidosSyncPendiente(false);
        })
        .catch((e) => console.error(e));
      return;
    }
    const body = JSON.stringify({
      orders,
      orderIndex: orders.map((p) => idAlmacenPedido(p)),
      routeRevision: rutaLocalRev || cargarRutaLocalRev(),
      routeOrdenada: hayRutaOrdenPendiente(),
    });
    void fetch('/api/orders/messenger', {
      method: 'PUT',
      headers,
      body,
      keepalive: true,
      credentials: 'same-origin',
    }).catch((e) => console.error(e));
  } catch (e) {
    console.error(e);
  }
}

function hayAlgunModalAbierto() {
  const nodos = document.querySelectorAll(
    '.modal-no-entregado-backdrop, #modalDecision, #modalPagoEntregado, #modalConfigNotificacion'
  );
  for (const el of nodos) {
    if (el && el.style && el.style.display === 'flex') return true;
  }
  return false;
}

function firmaPedidosParaRefresco() {
  let s = '';
  for (const p of pedidos) {
    if (!p) continue;
    s +=
      Number(p.id) +
      ':' +
      (p.entregado ? 1 : 0) +
      (p.enCurso ? 1 : 0) +
      (p.cancelado ? 1 : 0) +
      (p.llegoDestino ? 1 : 0) +
      (p.notificadoEnCamino ? 1 : 0) +
      '|' +
      (p.assignedTo || '') +
      '|' +
      (p.valor || '') +
      '|' +
      (p.nombre || '') +
      ';';
  }
  return s;
}

function configurarRefrescoPedidosMensajero() {
  if (configurarRefrescoPedidosMensajero._listo) return;
  configurarRefrescoPedidosMensajero._listo = true;
  window.setInterval(() => {
    if (!sesionUsuario || !appEstaOnline()) return;
    if (document.visibilityState === 'hidden') return;
    if (hayAlgunModalAbierto()) return;
    if (syncPedidosEnCurso) return;
    const antes = firmaPedidosParaRefresco();
    refrescarPedidosDesdeApi()
      .then(() => {
        const despues = firmaPedidosParaRefresco();
        if (antes === despues) return;
        renderPedidos();
        actualizarMarcadores({ conservarVista: true });
      })
      .catch((e) => console.error(e));
  }, 15000);
}

function configurarFlushSyncPedidosAlSalir() {
  if (configurarFlushSyncPedidosAlSalir._listo) return;
  configurarFlushSyncPedidosAlSalir._listo = true;
  window.addEventListener('pagehide', flushSyncPedidosAlSalir);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSyncPedidosAlSalir();
  });
}

function setAppLoadingVisible(visible, mensaje) {
  const el = document.getElementById('appLoadingOverlay');
  if (!el) return;
  const texto = el.querySelector('.app-loading-text');
  if (texto && mensaje) texto.textContent = String(mensaje);
  if (texto && !visible && !mensaje) {
    texto.textContent = 'Cargando pedidos, por favor espera...';
  }
  el.style.display = visible ? 'flex' : 'none';
  el.setAttribute('aria-hidden', visible ? 'false' : 'true');
}

async function mostrarLoadingYEsperarPintado(mensaje) {
  setAppLoadingVisible(true, mensaje || 'Cargando pedidos, por favor espera...');
  // Dos frames: permite que el overlay se pinte antes del trabajo pesado (crear tarjetas).
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function nombreMensajeroPorId(userId) {
  if (userId == null || userId === '') return '';
  const m = listaMensajerosCache.find((x) => String(x.id) === String(userId));
  return m && m.username ? String(m.username) : '';
}

async function syncPedidosAlServidor() {
  if (!sesionUsuario) return;
  if (syncPedidosEnCurso) {
    syncPedidosRepetir = true;
    return;
  }
  syncPedidosEnCurso = true;
  try {
    do {
      syncPedidosRepetir = false;
      const revAlEnviar = pedidosLocalRev || cargarPedidosLocalRev();
      const genAlEnviar = pedidosGeneracion;
      const orders = JSON.parse(JSON.stringify(filtrarPedidosEliminados(pedidos || [])));
      const orderIndex = orders.map((p) => idAlmacenPedido(p));
      try {
  if (esSesionAdmin()) {
    if (!edicionPedidosEnEstaSesion) return;
    const resp = await apiJson('/api/orders', {
      method: 'PUT',
            body: JSON.stringify({
              orders,
              orderIndex,
              clientRevision: revAlEnviar,
              catalogRevision: pedidosCatalogRev || cargarPedidosCatalogRev(),
              clientUpdatedAt: leerEdicionLocalPedidos(),
            }),
    });
    if (genAlEnviar !== pedidosGeneracion) {
      syncPedidosRepetir = true;
    } else if (resp && Array.isArray(resp.orders)) {
      aplicarMetaCatalogoDesdeServidor(resp);
      aplicarPedidosDesdeServidor(resp.orders);
    }
  } else {
          const ordenoRuta = hayRutaOrdenPendiente();
          const rutaResp = await apiJson('/api/orders/messenger', {
      method: 'PUT',
            body: JSON.stringify({
              orders,
              orderIndex,
              routeRevision: rutaLocalRev || cargarRutaLocalRev(),
              routeOrdenada: ordenoRuta,
            }),
          });
          const cambioDuranteEnvio =
            genAlEnviar !== pedidosGeneracion ||
            revAlEnviar !== (pedidosLocalRev || cargarPedidosLocalRev());
          if (rutaResp && rutaResp.routeRevision != null) {
            const srv = Math.max(0, Math.floor(Number(rutaResp.routeRevision) || 0));
            if (srv > 0) guardarRutaLocalRev(Math.max(rutaLocalRev || cargarRutaLocalRev(), srv));
            // Si seguiste moviendo pedidos mientras se enviaba, no se cierra el aviso:
            // el siguiente envío manda el orden completo, no solo el primer cambio.
            if (ordenoRuta && !cambioDuranteEnvio) limpiarRutaOrdenPendiente(srv);
          }
          if (cambioDuranteEnvio) syncPedidosRepetir = true;
        }
      } catch (e) {
        if (e && e.code === 'STALE_ORDERS') {
          try {
            const genAlLeer = pedidosGeneracion;
            const data = await apiJson('/api/orders', { method: 'GET' });
            if (genAlLeer !== pedidosGeneracion) return;
            pedidosCreadosEnSesion.clear();
            aplicarMetaCatalogoDesdeServidor(data);
            aplicarPedidosDesdeServidor(data.orders);
            marcarPedidosSyncPendiente(false);
            renderPedidos();
            actualizarMarcadores();
          } catch (_e2) {
            console.error(_e2);
          }
          return;
        }
        throw e;
      }
      if (revAlEnviar !== (pedidosLocalRev || cargarPedidosLocalRev())) {
        syncPedidosRepetir = true;
      } else {
        reintentosStalePedidos = 0;
      }
    } while (syncPedidosRepetir);
    if (!syncPedidosRepetir) marcarPedidosSyncPendiente(false);
  } catch (e) {
    marcarPedidosSyncPendiente(true);
    throw e;
  } finally {
    syncPedidosEnCurso = false;
    if (syncPedidosRepetir && hayPedidosSyncPendiente()) {
      syncPedidosRepetir = false;
      window.setTimeout(() => {
        void syncPedidosAlServidor().catch((err) => console.error(err));
      }, 0);
    }
  }
}

function preservarNotificacionEnCaminoLocal(listaNueva) {
  const prev = new Map((pedidos || []).map((p) => [clavePedido(p), p]));
  return (listaNueva || []).map((p) => {
    const loc = prev.get(clavePedido(p));
    const esperaEnrutar = pedidoEsperaEnrutarTrasNotificar(p && p.id, p && idTiendaPedido(p));
    if (p && p.enCurso && !p.entregado && !p.cancelado) {
      if ((loc && loc.notificadoEnCamino) || esperaEnrutar) {
        return {
          ...p,
          notificadoEnCamino: true,
          telefonosNotificadosEnCamino:
            Array.isArray(p.telefonosNotificadosEnCamino) && p.telefonosNotificadosEnCamino.length
              ? p.telefonosNotificadosEnCamino
              : (loc && loc.telefonosNotificadosEnCamino) || [],
        };
      }
      return p;
    }
    const base = loc ? { ...p, telefonosNotificadosEnCamino: loc.telefonosNotificadosEnCamino } : p;
    return alinearNotificacionSiSiguePendiente(base);
  });
}

function conservarPedidosPendientesDeServidor(delServidor) {
  const base = Array.isArray(delServidor) ? delServidor.slice() : [];
  const claves = new Set(base.map((p) => clavePedido(p)).filter(Boolean));
  const ids = new Set(base.map((p) => idAlmacenPedido(p)).filter((id) => id > 0));
  let faltaAlguno = false;
  for (const p of pedidos) {
    if (!p || !p.pendienteServidor || pedidoEstaEliminado(p)) continue;
    const k = clavePedido(p);
    const sid = idAlmacenPedido(p);
    if ((k && claves.has(k)) || (sid && ids.has(sid))) continue;
    base.push(p);
    if (k) claves.add(k);
    if (sid) ids.add(sid);
    faltaAlguno = true;
  }
  if (faltaAlguno) {
    marcarEdicionLocalPedidos();
    marcarPedidosSyncPendiente(true);
    programarSyncPedidosRemoto();
  }
  return base;
}

function aplicarPedidosDesdeServidor(raw) {
  const normalizados = filtrarPedidosEliminados(
    deduplicarPedidosPorId((Array.isArray(raw) ? raw : []).map(normalizarPedidoEnMemoria))
  );
  pedidos = preservarNotificacionEnCaminoLocal(
    conservarPedidosPendientesDeServidor(mezclarPedidosCreadosEnSesion(normalizados))
  );
  if (pedidos.length > 0) {
    nextPedidoId = Math.max(...pedidos.map((p) => p.id), 0) + 1;
  } else {
    nextPedidoId = 1;
  }
  guardarCachePedidos();
}

function fijarPedidosEnMemoria(lista) {
  pedidos = deduplicarPedidosPorId(lista);
  if (pedidos.length > 0) {
    nextPedidoId = Math.max(...pedidos.map((p) => p.id), 0) + 1;
  } else {
    nextPedidoId = 1;
  }
  guardarCachePedidos();
}

/**
 * Si el servidor tiene una ruta más nueva, se usa ese orden.
 * Si no, el mensajero conserva el suyo: el servidor solo agrega pedidos nuevos
 * y quita los que ya no están asignados.
 */
function secuenciaIdsRuta(lista) {
  return (Array.isArray(lista) ? lista : [])
    .map((p) => idAlmacenPedido(p))
    .filter((id) => Number.isFinite(id) && id > 0);
}

function mismaSecuenciaRuta(a, b) {
  const sa = secuenciaIdsRuta(a);
  const sb = secuenciaIdsRuta(b);
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function fusionarPedidosMensajeroConservandoOrden(delServidor, conservarObjetosLocales, aplicarOrdenServidor) {
  const remotos = deduplicarPedidosPorId(
    (Array.isArray(delServidor) ? delServidor : []).map(normalizarPedidoEnMemoria)
  );
  const claveFila = (p) => {
    const sid = Number(p && p.storageId);
    if (Number.isFinite(sid) && sid > 0) return `row:${sid}`;
    return clavePedido(p);
  };
  const porServidor = new Map(remotos.map((p) => [claveFila(p), p]));
  const base = Array.isArray(pedidos) && pedidos.length > 0 ? pedidos : [];
  const vistos = new Set();
  const out = [];
  if (aplicarOrdenServidor) {
    const porLocal = new Map(base.map((p) => [claveFila(p), p]));
    for (const remoto of remotos) {
      const k = claveFila(remoto);
      if (!k || vistos.has(k)) continue;
      vistos.add(k);
      const local = porLocal.get(k);
      if (conservarObjetosLocales && local) {
        const copia = normalizarPedidoEnMemoria({ ...local });
        if (remoto.storageId) copia.storageId = remoto.storageId;
        out.push(copia);
      } else {
        out.push(remoto);
      }
    }
    return out.map(alinearNotificacionSiSiguePendiente);
  }
  for (const p of base) {
    const k = claveFila(p);
    if (!k || vistos.has(k) || !porServidor.has(k)) continue;
    vistos.add(k);
    if (conservarObjetosLocales) {
      const remoto = porServidor.get(k);
      const local = normalizarPedidoEnMemoria({ ...p });
      if (remoto && remoto.storageId) local.storageId = remoto.storageId;
      out.push(local);
    } else {
      const remoto = porServidor.get(k);
      out.push(
        p.notificadoEnCamino && remoto && !remoto.notificadoEnCamino
          ? {
              ...remoto,
              notificadoEnCamino: true,
              telefonosNotificadosEnCamino: p.telefonosNotificadosEnCamino || [],
            }
          : remoto
      );
    }
  }
  for (const p of remotos) {
    const k = claveFila(p);
    if (!k || vistos.has(k)) continue;
    vistos.add(k);
    out.push(p);
  }
  return out.map(alinearNotificacionSiSiguePendiente);
}

function routeNoticeEsNuevo(data) {
  if (!data || !data.routeNotice || !data.routeNotice.at) return false;
  const at = Number(data.routeNotice.at) || 0;
  const key = `delivery_route_notice_seen_u${sesionUsuario ? sesionUsuario.id : '0'}`;
  let prev = 0;
  try { prev = Number(localStorage.getItem(key) || '0') || 0; } catch (_e) { prev = 0; }
  return at > prev;
}

function avisarCambioOrdenSiHaceFalta(data) {
  if (!data || !data.routeNotice || !data.routeNotice.at) return;
    const at = Number(data.routeNotice.at) || 0;
    const key = `delivery_route_notice_seen_u${sesionUsuario ? sesionUsuario.id : '0'}`;
    let prev = 0;
    try { prev = Number(localStorage.getItem(key) || '0') || 0; } catch (_e) { prev = 0; }
    if (at > prev) {
      const msg = String(data.routeNotice.message || 'Se modificó el orden de tus pedidos.');
      mostrarToast(msg, 'info', 9000);
      try { localStorage.setItem(key, String(at)); } catch (_e) {}
    }
  }

async function refrescarPedidosDesdeApi() {
  const genAlIniciar = pedidosGeneracion;
  if (esSesionAdmin()) {
    const data = await apiJson('/api/orders', { method: 'GET' });
    if (genAlIniciar !== pedidosGeneracion) return;
    const serverRev = Number(data.clientRevision || 0) || 0;
    const localCatalogRev = pedidosCatalogRev || cargarPedidosCatalogRev();
    const servidorMasNuevo = serverRev > localCatalogRev;
    if (edicionPedidosEnEstaSesion && !servidorMasNuevo) return;
    if (servidorMasNuevo) pedidosCreadosEnSesion.clear();
    aplicarMetaCatalogoDesdeServidor(data);
    aplicarPedidosDesdeServidor(data.orders);
    if (!edicionPedidosEnEstaSesion || servidorMasNuevo) marcarPedidosSyncPendiente(false);
    avisarCambioOrdenSiHaceFalta(data);
    return;
  }

  const data = await apiJson('/api/orders', { method: 'GET' });
  if (genAlIniciar !== pedidosGeneracion) return;
  aplicarMetaCatalogoDesdeServidor(data);
  const delServidor = deduplicarPedidosPorId(
    filtrarPedidosEliminados((Array.isArray(data.orders) ? data.orders : []).map(normalizarPedidoEnMemoria))
  );
  const serverAt = Math.max(Number(data.catalogUpdatedAt) || 0, Number(data.updatedAt) || 0);
  const localAt = leerEdicionLocalPedidos();
  const serverRutaRev = Math.max(0, Math.floor(Number(data.routeRevision || 0) || 0));
  const localRutaRev = rutaLocalRev || cargarRutaLocalRev();
  const catalogoServidorMasNuevo = serverAt > 0 && serverAt >= localAt;
  const localMasNuevo = serverAt > 0 && localAt > serverAt;
  // La lista asignada del servidor manda: si en el PC se borró o se cargó, el celular no revive la copia vieja.
  const conservarLocal = localMasNuevo && !catalogoServidorMasNuevo;
  const aplicarOrdenServidor =
    catalogoServidorMasNuevo || (!hayRutaOrdenPendiente() && serverRutaRev > leerRutaVistaRev());
  fijarPedidosEnMemoria(
    fusionarPedidosMensajeroConservandoOrden(delServidor, conservarLocal, aplicarOrdenServidor)
  );
  if (aplicarOrdenServidor) guardarRutaVistaRev(serverRutaRev);
  if (!aplicarOrdenServidor && !hayRutaOrdenPendiente() && !mismaSecuenciaRuta(pedidos, delServidor)) {
    marcarRutaOrdenPendiente();
  }
  if (hayRutaOrdenPendiente() || (conservarLocal && (localMasNuevo || hayPedidosSyncPendiente()))) {
    await syncPedidosAlServidor();
    const dataTrasSync = await apiJson('/api/orders', { method: 'GET' });
    if (genAlIniciar !== pedidosGeneracion) return;
    aplicarMetaCatalogoDesdeServidor(dataTrasSync);
    const delServidorTrasSync = deduplicarPedidosPorId(
      filtrarPedidosEliminados((Array.isArray(dataTrasSync.orders) ? dataTrasSync.orders : []).map(normalizarPedidoEnMemoria))
    );
    const rutaTrasSync = Math.max(0, Math.floor(Number(dataTrasSync.routeRevision || 0) || 0));
    const ordenTrasSync = !hayRutaOrdenPendiente() && rutaTrasSync > leerRutaVistaRev();
    fijarPedidosEnMemoria(
      fusionarPedidosMensajeroConservandoOrden(delServidorTrasSync, false, ordenTrasSync || catalogoServidorMasNuevo)
    );
    if (ordenTrasSync || catalogoServidorMasNuevo) guardarRutaVistaRev(rutaTrasSync);
    marcarPedidosSyncPendiente(false);
    avisarCambioOrdenSiHaceFalta(dataTrasSync);
    return;
  }
  guardarRutaLocalRev(Math.max(localRutaRev, serverRutaRev));
  if (!localMasNuevo || catalogoServidorMasNuevo) marcarPedidosSyncPendiente(false);
  avisarCambioOrdenSiHaceFalta(data);
}

function escapeHtmlAttr(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Texto en HTML (tarjetas, popups), sin comillas para atributos. */
function escapeHtmlTexto(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function lineasProductosDesdeArray(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return [];
  const plano = [];
  for (const item of arr) {
    String(item || '')
      .split(/\r?\n/)
      .forEach((linea) => plano.push(linea));
  }
  const vistos = new Set();
  const out = [];
  for (const raw of plano) {
    const p = String(raw || '').trim();
    if (!p || /^cambio\.?$/i.test(p) || esLineaPlantillaPedidoNoProducto(p)) continue;
    const clave = p.toLowerCase().replace(/\s+/g, ' ');
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    out.push(p);
  }
  return out;
}

/** Quita emojis/tonos de piel al inicio de línea (📍, 🙋🏻, etc.). */
function quitarPrefijoEmojiLinea(s) {
  let L = String(s || '').trim();
  for (let i = 0; i < 4; i++) {
    const next = L
      .replace(/^[\u200B-\u200D\uFEFF\uFE0F]+/g, '')
      .replace(
        /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:\u{1F3FB}|\u{1F3FC}|\u{1F3FD}|\u{1F3FE}|\u{1F3FF})?\uFE0F?(?:\u200D(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:\u{1F3FB}|\u{1F3FC}|\u{1F3FD}|\u{1F3FE}|\u{1F3FF})?\uFE0F?)*\s*/u,
        ''
      )
      .trim();
    if (next === L) break;
    L = next;
  }
  return L;
}

/**
 * Productos = solo lo que hay entre la línea "Producto(s)" y "¿Todo en orden?".
 */
function extraerProductosSoloDelBloque(bloque) {
  const text = String(bloque || '').replace(/\r\n/g, '\n');
  if (!text.trim()) return [];

  // Primer bloque Producto … hasta “¿Todo en orden?”, el formulario de envío u horario.
  const re = /(?:^|\n)[ \t]*Producto(?:s)?\b[^\n]*\n([\s\S]*?)(?=\n[ \t]*¿?\s*Todo\s+en\s+orden\b|\n[ \t]*Para\s+realizar\s+tu\s+env[ií]o\b|\n[ \t]*Para\s+agilizar\b|\n[ \t]*Horario\b|$)/i;
  const m = text.match(re);
  let chunk = m && m[1] ? m[1] : '';
  if (!chunk) {
    // Respaldo: encabezado y producto en la misma línea
    const m2 = text.match(/(?:^|\n)[ \t]*Producto(?:s)?\b[^\n]*:\s*([^\n]+)/i);
    if (m2 && m2[1]) {
      const one = quitarPrefijoEmojiLinea(m2[1]);
      if (one && !esLineaResiduoGuiaNoProducto(one)) return [one];
    }
    return [];
  }

  const out = [];
  for (const raw of chunk.split('\n')) {
    let L = String(raw || '').trim();
    if (!L) continue;
    L = L.replace(/^\*+\s*/, '').replace(/\s*\*+$/, '');
    L = L.replace(/^[•\u2022\-\*]\s*/, '').replace(/^\d+[\.)]\s+/, '').trim();
    L = quitarPrefijoEmojiLinea(L);
    if (!L || /^[\uD800-\uDFFF]+$/.test(L)) continue;
    if (esLineaResiduoGuiaNoProducto(L)) continue;
    out.push(L);
  }
  return out;
}

/** Líneas que nunca deben aparecer como producto. */
function esLineaResiduoGuiaNoProducto(linea) {
  const L = quitarPrefijoEmojiLinea(
    String(linea || '')
      .trim()
      .replace(/^[*_~`•\u2022\-]+\s*/, '')
  );
  if (!L) return true;
  if (/^https?:/i.test(L)) return true;
  if (/^¿?\s*Todo\s+en\s+orden\b/i.test(L)) return true;
  if (/^Para\s+agilizar\b/i.test(L)) return true;
  if (/^Para\s+realizar\s+tu\s+env[ií]o\b/i.test(L)) return true;
  if (/completes?\s+los\s+siguientes\s+datos/i.test(L)) return true;
  if (/^Env[ií]o\b/i.test(L)) return true;
  if (/^Horario\b/i.test(L)) return true;
  if (/^Transcurso\s+del\s+d[ií]a\b/i.test(L)) return true;
  if (/\bentre\s+\d{1,2}\s*:\s*\d{2}\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)\s*y\s+\d{1,2}/i.test(L)) return true;
  if (/^\d+\s*:\s*$/.test(L)) return true;
  if (
    /^(?:Direcci[oó]n|Ubicaci[oó]n|Nombre|Tel[ée]fono|Celular|WhatsApp|M[oó]vil|Valor|Total|A\s+recoger|Por\s+cobrar|Recaudo|Pago|N[uú]mero|Localidad|Barrio)\b/i.test(
      L
    )
  ) {
    return true;
  }
  if (/recibir[aá]\s+el\s+pedido/i.test(L)) return true;
  if (/^quien\s+recib/i.test(L)) return true;
  if (/barrio\s+y\s+localidad/i.test(L)) return true;
  if (/\blocalidad\b/i.test(L) && L.length < 80) return true;
  if (/^[\d\s+().-]{7,}$/.test(L) && L.replace(/\D/g, '').length >= 7) return true;
  if (/^\$?\s*[\d.,]+\s*$/.test(L)) return true;
  if (/^(?:Producto|Productos)\b/i.test(L) && !/:\s*\S/.test(L)) return true;
  if (
    /^(?:calle|carrera|cra\.?|cl\.?|kr\.?|av\.?|avenida|diagonal|dg\.?|diag\.?|transversal|tv\.?|conjunto|mz\.?|manzana|torre|apto\.?|apartamento|casa)\b/i.test(
      L
    )
  ) {
    return true;
  }
  return false;
}

function esLineaPlantillaPedidoNoProducto(linea) {
  return esLineaResiduoGuiaNoProducto(linea);
}

/** Solo "Valor a pagar" / "Valor a recoger". Nunca el $12.000 del Envío. */
function extraerValorAPagarDesdeBloque(bloque) {
  const text = String(bloque || '').replace(/\r\n/g, '\n');
  // Preferencia estricta: Valor a pagar / Valor a recoger
  let m = text.match(/Valor\s+a\s+pagar[^\n]*:\s*\n?[ \t]*([\d.,]+)/i);
  if (m) {
    const d = m[1].replace(/[^\d]/g, '');
    if (d) return d;
  }
  m = text.match(/Valor\s+a\s+recoger[^\n]*:\s*\n?[ \t]*([\d.,]+)/i);
  if (m) {
    const d = m[1].replace(/[^\d]/g, '');
    if (d) return d;
  }
  // 💰 Valor… (sin Envío)
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i].trim();
    if (/Env[ií]o/i.test(L)) continue;
    if (!/💰/.test(L) || !/\bValor\b/i.test(L)) continue;
    const mMisma = L.match(/:\s*\$?\s*([\d.,]+)/);
    if (mMisma) {
      const d = mMisma[1].replace(/[^\d]/g, '');
      if (d) return d;
    }
    for (let j = i + 1; j < lines.length; j++) {
      const n = lines[j].trim();
      if (!n) continue;
      if (/Env[ií]o|Horario|Producto|Todo\s+en\s+orden/i.test(n)) break;
      const d = n.replace(/[^\d]/g, '');
      if (d) return d;
      break;
    }
  }
  return null;
}

const PARSER_PEDIDOS_BUILD = '20260825f';

function lineasProductosPedidoNormalizadas(pedido) {
  const lineas = lineasProductosDesdeArray(pedido && pedido.productos);
  if (!pedido || lineas.length === 0) return lineas;
  const nombre = String(pedido.nombre || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const direccion = String(pedido.direccion || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return lineas.filter((linea) => {
    const clave = String(linea || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (!clave) return false;
    if (nombre && clave === nombre) return false;
    if (direccion && clave === direccion) return false;
    if (direccion && clave.length >= 12 && direccion.includes(clave)) return false;
    return true;
  });
}

/** Texto multilínea (p. ej. modal editar) → array `productos` del pedido. */
function productosPedidoDesdeTextoPlano(texto) {
  return lineasProductosDesdeArray(String(texto || '').split(/\r?\n/));
}

/** Un renglón por producto (WhatsApp / texto plano). */
function textoProductosEntregaParaSoporte(pedido) {
  const lineas = lineasProductosPedidoNormalizadas(pedido);
  if (lineas.length === 0) return 'No especificado';
  return lineas.join('\n');
}

/** Un renglón por producto en HTML (<br>), para tarjetas y mapa. */
function htmlProductosPedidoMultilinea(pedido) {
  const lineas = lineasProductosPedidoNormalizadas(pedido);
  if (lineas.length === 0) return 'No especificado';
  return lineas.map((t) => escapeHtmlTexto(t)).join('<br>');
}

function htmlProductosArrayMultilinea(productos) {
  const lineas = lineasProductosDesdeArray(productos);
  if (lineas.length === 0) return 'No especificado';
  return lineas.map((t) => escapeHtmlTexto(t)).join('<br>');
}

/**
 * Avisos flotantes desactivados a petición: no mostrar mensajes en esquina.
 * Las confirmaciones importantes siguen en modales / WhatsApp.
 */
function mostrarToast(_mensaje, _tipo = 'info', _duracionMs = 5200) {
  return;
}

function scrollToTopApp() {
  const subir = () => {
    window.scrollTo(0, 0);
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
  };
  subir();
  requestAnimationFrame(subir);
  window.setTimeout(subir, 80);
}

function elementoUltimoPedido() {
  const cards = document.querySelectorAll('#listaPedidos .pedido');
  if (cards.length > 0) return cards[cards.length - 1];
  return document.getElementById('sectionListaPedidos');
}

function scrollAlUltimoPedidoApp() {
  const el = elementoUltimoPedido();
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

function scrollToMapaApp() {
  const el = document.getElementById('sectionMapaEntregas');
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  window.setTimeout(() => {
    try {
      if (mapa && typeof mapa.invalidateSize === 'function') mapa.invalidateSize();
    } catch (_e) {}
  }, 450);
}

function mapaEstaEnVista() {
  const el = document.getElementById('mapa');
  if (!el) return false;
  const principal = document.getElementById('appVistaPrincipal');
  if (principal && getComputedStyle(principal).display === 'none') return false;
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight || 1;
  const vw = window.innerWidth || 1;
  const visibleH = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
  const visibleW = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
  if (visibleH <= 0 || visibleW <= 0 || r.height <= 0) return false;
  return visibleH >= Math.min(72, r.height * 0.28);
}

function accionFabMapaOUltimoPedido() {
  if (!mapaEstaEnVista()) scrollToMapaApp();
  else scrollAlUltimoPedidoApp();
}

let fabNavegacionScrollRaf = null;

function ultimoPedidoEstaEnVista() {
  const el = elementoUltimoPedido();
  if (!el) return true;
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight || 1;
  return r.top >= 0 && r.bottom <= vh + 8;
}

function actualizarVisibilidadFabNavegacion() {
  const fabUp = document.getElementById('fabNavegacionArriba');
  const fabMap = document.getElementById('fabNavegacionMapa');
  const y = window.scrollY ?? document.documentElement.scrollTop ?? 0;
  const margenArriba = 48;
  if (fabUp) {
    const mostrar = y > margenArriba;
    fabUp.classList.toggle('fab-app-btn--hidden', !mostrar);
    fabUp.setAttribute('aria-hidden', mostrar ? 'false' : 'true');
  }
  if (fabMap) {
    const mapaVisible = mapaEstaEnVista();
    const etiqueta = mapaVisible ? 'Ir al último pedido' : 'Ir al mapa';
    fabMap.title = etiqueta;
    fabMap.setAttribute('aria-label', etiqueta);
    const ocultar = mapaVisible && ultimoPedidoEstaEnVista();
    fabMap.classList.toggle('fab-app-btn--hidden', ocultar);
    fabMap.setAttribute('aria-hidden', ocultar ? 'true' : 'false');
  }
}

function ajustarAltoSeccionMapa() {
  const mapaSec = document.getElementById('sectionMapaEntregas');
  const mapaEl = document.getElementById('mapa');
  let cambio = false;
  if (mapaSec && (mapaSec.style.height || mapaSec.style.maxHeight)) {
    mapaSec.style.height = '';
    mapaSec.style.maxHeight = '';
    cambio = true;
  }
  if (mapaEl && mapaEl.style.height) {
    mapaEl.style.height = '';
    cambio = true;
  }
  if (!mapa || typeof mapa.invalidateSize !== 'function') return;
  mapa.invalidateSize();
  if (cambio) {
    mapaAjustado = false;
    ajustarVistaMapa();
  }
}

function programarAjusteAltoMapa() {
  requestAnimationFrame(() => ajustarAltoSeccionMapa());
}

function programarActualizacionFabNavegacion() {
  if (fabNavegacionScrollRaf != null) return;
  fabNavegacionScrollRaf = requestAnimationFrame(() => {
    fabNavegacionScrollRaf = null;
    actualizarVisibilidadFabNavegacion();
  });
}

function configurarFabNavegacionScroll() {
  const run = () => programarActualizacionFabNavegacion();
  window.addEventListener('scroll', run, { passive: true });
  window.addEventListener('resize', () => {
    run();
    programarAjusteAltoMapa();
  }, { passive: true });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(run).catch(() => {});
  }
  requestAnimationFrame(() => {
    run();
    window.setTimeout(run, 320);
  });
}

function exponerDebugAppDelivery() {
  try {
    window.__appDelivery = {
      recargarPedidos: () => {
        cargarPedidosDesdeLocalStorage();
        renderPedidos();
      },
    };
  } catch (_e) {}
}

function migrarCachePedidosDesdeClavesAntiguas() {
  if (!sesionUsuario?.id) return;
  try {
    const userKey = getCachePedidosStorageKey();
    if (localStorage.getItem(userKey)) return;
    const legacyUserKey = `${CACHE_PEDIDOS_LEGACY_KEY}_${sesionUsuario.id}`;
    const legacyUser = localStorage.getItem(legacyUserKey);
    if (legacyUser) {
      localStorage.setItem(userKey, legacyUser);
    }
  } catch (_e) {}
}

/** Normaliza texto tipo UUID en asignaciones legacy (import). */
function normalizarUuidAsignacion(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  return s.toLowerCase();
}

function limpiarCachePedidosLocal() {
  try {
    const userKey = getCachePedidosStorageKey();
    if (userKey) localStorage.removeItem(userKey);
    if (sesionUsuario?.id) {
      localStorage.removeItem(`${CACHE_PEDIDOS_LEGACY_KEY}_${sesionUsuario.id}`);
    }
  } catch (_e) {}
}
const CONFIG_NOTIFICACION_AYUDA_DEFAULT =
  'Configura tus medios de pago personales o marca la opción de usar los de la tienda. Se incluyen en el WhatsApp al notificar al cliente.';

/** Si el usuario guardó la config y luego intenta notificar, se reanuda el envío. */
let notificacionEnCaminoPendienteTrasConfig = null;

let paymentConfigEstado = {
  personal: mediosPagoVacio(),
  usarMediosTienda: false,
  tienda: mediosPagoVacio(),
  effective: mediosPagoVacio(),
};

function mediosPagoVacio() {
  return {
    tieneNequi: false,
    tieneDaviplata: false,
    numeroNequi: '',
    numeroDaviplata: '',
    nombreTitular: '',
    tieneLlave: false,
    llavePago: '',
  };
}

function boolConfigNotificacion(valor, predeterminado) {
      if (typeof valor === 'boolean') return valor;
  if (typeof valor === 'number') return valor !== 0;
      if (typeof valor === 'string') {
        const normalizado = valor.trim().toLowerCase();
    if (normalizado === 'false' || normalizado === '0') return false;
    if (normalizado === 'true' || normalizado === '1') return true;
      }
      return predeterminado;
}

function parsearMediosPagoCliente(cfg) {
  const g = cfg && typeof cfg === 'object' ? cfg : {};
  const legacyNum = String(g.numeroDigital || '').replace(/\D/g, '');
  let numeroNequi = String(g.numeroNequi || '').replace(/\D/g, '');
  let numeroDaviplata = String(g.numeroDaviplata || '').replace(/\D/g, '');
  if (!numeroNequi && legacyNum) numeroNequi = legacyNum;
  if (!numeroDaviplata && legacyNum) numeroDaviplata = legacyNum;
  const llavePago = String(g.llavePago || '').trim();
    return {
    tieneNequi: boolConfigNotificacion(g.tieneNequi, false) || !!numeroNequi,
    tieneDaviplata: boolConfigNotificacion(g.tieneDaviplata, false) || !!numeroDaviplata,
    numeroNequi,
    numeroDaviplata,
    nombreTitular: String(g.nombreTitular || '').trim(),
    tieneLlave: boolConfigNotificacion(g.tieneLlave, false) || !!llavePago,
    llavePago,
  };
}

function mediosPagoNotificacionListos(cfg) {
  const c = parsearMediosPagoCliente(cfg);
  if (c.tieneNequi && c.numeroNequi) return true;
  if (c.tieneDaviplata && c.numeroDaviplata) return true;
  if (c.tieneLlave && c.llavePago) return true;
  return false;
}

function obtenerMediosPagoListosParaNotificar() {
  const candidatos = [
    paymentConfigEstado.effective,
    paymentConfigEstado.personal,
    paymentConfigEstado.tienda,
  ];
  for (const cfg of candidatos) {
    const parsed = parsearMediosPagoCliente(cfg);
    if (mediosPagoNotificacionListos(parsed)) return parsed;
  }
  return parsearMediosPagoCliente(paymentConfigEstado.effective);
}

function mensajeErrorMediosPago(cfg) {
  const c = parsearMediosPagoCliente(cfg);
  if (!c.tieneNequi && !c.tieneDaviplata && !c.tieneLlave) {
    return 'Marca al menos un medio de pago (Nequi, Daviplata o Bre-B).';
  }
  if (c.tieneNequi && !c.numeroNequi) {
    return 'Indica el número de Nequi o desmarca ese medio.';
  }
  if (c.tieneDaviplata && !c.numeroDaviplata) {
    return 'Indica el número de Daviplata o desmarca ese medio.';
  }
  if (c.tieneLlave && !c.llavePago) {
    return 'Indica la llave Bre-B o desmarca ese medio.';
  }
  if (!mediosPagoNotificacionListos(c)) {
    return 'Completa al menos un medio de pago con sus datos.';
  }
  return '';
}

function actualizarAvisoModalConfigNotificacion() {
  const ayuda = document.querySelector('#modalConfigNotificacion .config-notificacion-ayuda');
  const avisoTienda = document.getElementById('cfgAvisoMediosTienda');
  if (ayuda) {
    ayuda.textContent = notificacionEnCaminoPendienteTrasConfig
      ? 'Para enviar la notificación al cliente, completa tus medios de pago o usa los de la tienda y pulsa Guardar.'
      : CONFIG_NOTIFICACION_AYUDA_DEFAULT;
  }
  if (avisoTienda) {
    const listo = mediosPagoNotificacionListos(paymentConfigEstado.tienda);
    avisoTienda.textContent = listo
      ? 'Usarás los medios de pago configurados por la tienda en el panel de administración.'
      : 'La tienda aún no tiene medios de pago configurados. El administrador debe completarlos en Usuarios y roles.';
    avisoTienda.style.display = document.getElementById('cfgUsarMediosTienda')?.checked ? 'block' : 'none';
  }
}

function limpiarErrorConfigNotificacion() {
  const err = document.getElementById('configNotificacionError');
  if (err) err.textContent = '';
}

function mostrarErrorConfigNotificacion(texto) {
  const err = document.getElementById('configNotificacionError');
  if (err) err.textContent = String(texto || '');
}

function limpiarErrorMediosPagoTienda() {
  const err = document.getElementById('configTiendaError');
  if (err) err.textContent = '';
}

function mostrarErrorMediosPagoTienda(texto) {
  const err = document.getElementById('configTiendaError');
  if (err) err.textContent = String(texto || '');
}

function claveCachePayment() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryPayment_v1_${uid}`;
}

function guardarPaymentConfigLocal() {
  try {
    localStorage.setItem(claveCachePayment(), JSON.stringify(paymentConfigEstado));
  } catch (_e) {}
}

function cargarPaymentConfigLocal() {
  try {
    const raw = localStorage.getItem(claveCachePayment());
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return false;
    paymentConfigEstado = {
      personal: parsearMediosPagoCliente(data.personal),
      usarMediosTienda: !!data.usarMediosTienda,
      tienda: parsearMediosPagoCliente(data.tienda),
      effective: parsearMediosPagoCliente(data.effective),
    };
    return true;
  } catch (_e) {
    return false;
  }
}

async function refrescarPaymentConfigDesdeServidor() {
  if (!sesionUsuario) return;
  try {
    const data = await apiJson('/api/payment-config/me', { method: 'GET' });
    paymentConfigEstado = {
      personal: parsearMediosPagoCliente(data.personal),
      usarMediosTienda: !!data.usarMediosTienda,
      tienda: parsearMediosPagoCliente(data.tienda),
      effective: parsearMediosPagoCliente(data.effective),
    };
    guardarPaymentConfigLocal();
  } catch (e) {
    console.error(e);
    cargarPaymentConfigLocal();
  }
}

async function refrescarMediosPagoTiendaDesdeServidor() {
  if (!esSesionAdmin()) return;
  try {
    const data = await apiJson('/api/payment-config/tienda', { method: 'GET' });
    paymentConfigEstado.tienda = parsearMediosPagoCliente(data.tienda);
  } catch (e) {
    console.error(e);
  }
}

function leerMediosPagoPersonalDesdeUI() {
  const tieneNequi = document.getElementById('cfgTieneNequi');
  const tieneDaviplata = document.getElementById('cfgTieneDaviplata');
  const numeroNequi = document.getElementById('cfgNumeroNequi');
  const numeroDaviplata = document.getElementById('cfgNumeroDaviplata');
  const tieneLlave = document.getElementById('cfgTieneLlave');
  const llavePago = document.getElementById('cfgLlavePago');
  if (!tieneNequi || !tieneDaviplata || !numeroNequi || !numeroDaviplata || !tieneLlave || !llavePago) {
    return null;
  }
  return parsearMediosPagoCliente({
    tieneNequi: !!tieneNequi.checked,
    tieneDaviplata: !!tieneDaviplata.checked,
    numeroNequi: String(numeroNequi.value || '').replace(/\D/g, ''),
    numeroDaviplata: String(numeroDaviplata.value || '').replace(/\D/g, ''),
    tieneLlave: !!tieneLlave.checked,
    llavePago: String(llavePago.value || '').trim(),
  });
}

function leerMediosPagoTiendaDesdeUI() {
  const tieneNequi = document.getElementById('cfgTiendaTieneNequi');
  const tieneDaviplata = document.getElementById('cfgTiendaTieneDaviplata');
  const numeroNequi = document.getElementById('cfgTiendaNumeroNequi');
  const numeroDaviplata = document.getElementById('cfgTiendaNumeroDaviplata');
  const nombreTitular = document.getElementById('cfgTiendaNombreTitular');
  const tieneLlave = document.getElementById('cfgTiendaTieneLlave');
  const llavePago = document.getElementById('cfgTiendaLlavePago');
  if (!tieneNequi || !tieneDaviplata || !numeroNequi || !numeroDaviplata || !nombreTitular || !tieneLlave || !llavePago) {
    return null;
  }
  return parsearMediosPagoCliente({
    tieneNequi: !!tieneNequi.checked,
    tieneDaviplata: !!tieneDaviplata.checked,
    numeroNequi: String(numeroNequi.value || '').replace(/\D/g, ''),
    numeroDaviplata: String(numeroDaviplata.value || '').replace(/\D/g, ''),
    nombreTitular: String(nombreTitular.value || '').trim(),
    tieneLlave: !!tieneLlave.checked,
    llavePago: String(llavePago.value || '').trim(),
  });
}

function cargarCachePedidos() {
  try {
    const raw = localStorage.getItem(getCachePedidosStorageKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch (_e) {
    return [];
  }
}

function guardarCachePedidos() {
  try {
    const lista = Array.isArray(pedidos) ? pedidos : [];
    const dedup = deduplicarPedidosPorId(lista);
    localStorage.setItem(getCachePedidosStorageKey(), JSON.stringify(dedup));
  } catch (err) {
    console.error('[app-delivery] No se pudo guardar en localStorage:', err);
    mostrarToast(
      'No se pudieron guardar los pedidos en este navegador. Revisa el modo privado o que no esté bloqueado el almacenamiento local.',
      'error',
      8000
    );
  }
}

/** Quita copias del mismo registro. Dos pedidos con distinto id de almacén se conservan. */
function deduplicarPedidosPorId(lista) {
  const arr = Array.isArray(lista) ? lista : [];
  const claveUnica = (p) => {
    const sid = Number(p && p.storageId);
    if (Number.isFinite(sid) && sid > 0) return `row:${sid}`;
    return clavePedido(p);
  };
  const map = new Map();
  arr.forEach((p) => {
    const k = claveUnica(p);
    if (!k) return;
    map.set(k, p);
  });
  const seen = new Set();
  const out = [];
  arr.forEach((p) => {
    const k = claveUnica(p);
    if (!k || seen.has(k)) return;
    seen.add(k);
    const ultimo = map.get(k);
    if (ultimo) out.push(ultimo);
  });
  return asegurarIdsAlmacenPedidos(out);
}

function actualizarVisibilidadConfigNotificacion() {
  const usarTienda = document.getElementById('cfgUsarMediosTienda');
  const personalWrap = document.getElementById('cfgPersonalMediosWrap');
  const nequiWrap = document.getElementById('cfgNumeroNequiWrap');
  const daviWrap = document.getElementById('cfgNumeroDaviplataWrap');
  const llaveWrap = document.getElementById('cfgLlaveWrap');
  const tieneNequi = document.getElementById('cfgTieneNequi');
  const tieneDaviplata = document.getElementById('cfgTieneDaviplata');
  const tieneLlave = document.getElementById('cfgTieneLlave');
  const usaTienda = !!(usarTienda && usarTienda.checked);
  if (personalWrap) {
    personalWrap.style.display = usaTienda ? 'none' : 'block';
    personalWrap.querySelectorAll('input').forEach((inp) => {
      inp.disabled = usaTienda;
    });
  }
  if (nequiWrap) nequiWrap.style.display = !usaTienda && tieneNequi?.checked ? 'block' : 'none';
  if (daviWrap) daviWrap.style.display = !usaTienda && tieneDaviplata?.checked ? 'block' : 'none';
  if (llaveWrap) llaveWrap.style.display = !usaTienda && tieneLlave?.checked ? 'block' : 'none';
  actualizarAvisoModalConfigNotificacion();
}

function actualizarVisibilidadMediosPagoTienda() {
  const nequiWrap = document.getElementById('cfgTiendaNumeroNequiWrap');
  const daviWrap = document.getElementById('cfgTiendaNumeroDaviplataWrap');
  const nombreWrap = document.getElementById('cfgTiendaNombreTitularWrap');
  const llaveWrap = document.getElementById('cfgTiendaLlaveWrap');
  const tieneNequi = document.getElementById('cfgTiendaTieneNequi');
  const tieneDaviplata = document.getElementById('cfgTiendaTieneDaviplata');
  const tieneLlave = document.getElementById('cfgTiendaTieneLlave');
  const mostrarNum = !!((tieneNequi && tieneNequi.checked) || (tieneDaviplata && tieneDaviplata.checked));
  if (nequiWrap) nequiWrap.style.display = tieneNequi?.checked ? 'block' : 'none';
  if (daviWrap) daviWrap.style.display = tieneDaviplata?.checked ? 'block' : 'none';
  if (nombreWrap) nombreWrap.style.display = mostrarNum ? 'block' : 'none';
  if (llaveWrap) llaveWrap.style.display = tieneLlave?.checked ? 'block' : 'none';
}

function cargarConfigNotificacionEnUI() {
  const usarTienda = document.getElementById('cfgUsarMediosTienda');
  const tieneNequi = document.getElementById('cfgTieneNequi');
  const tieneDaviplata = document.getElementById('cfgTieneDaviplata');
  const numeroNequi = document.getElementById('cfgNumeroNequi');
  const numeroDaviplata = document.getElementById('cfgNumeroDaviplata');
  const tieneLlave = document.getElementById('cfgTieneLlave');
  const llavePago = document.getElementById('cfgLlavePago');
  if (!usarTienda || !tieneNequi || !tieneDaviplata || !numeroNequi || !numeroDaviplata || !tieneLlave || !llavePago) {
    return;
  }

  const usarTiendaRow = usarTienda.closest('.config-check--destacado');
  if (usarTiendaRow) usarTiendaRow.style.display = esSesionMensajero() ? '' : 'none';

  const p = paymentConfigEstado.personal;
  usarTienda.checked = !!paymentConfigEstado.usarMediosTienda;
  tieneNequi.checked = !!p.tieneNequi;
  tieneDaviplata.checked = !!p.tieneDaviplata;
  numeroNequi.value = p.numeroNequi || '';
  numeroDaviplata.value = p.numeroDaviplata || '';
  tieneLlave.checked = !!p.tieneLlave;
  llavePago.value = p.llavePago || '';
  limpiarErrorConfigNotificacion();

  if (!usarTienda.dataset.bound) {
    usarTienda.dataset.bound = '1';
    usarTienda.onchange = () => actualizarVisibilidadConfigNotificacion();
  }
  [tieneNequi, tieneDaviplata, tieneLlave].forEach((el) => {
    el.onchange = () => actualizarVisibilidadConfigNotificacion();
  });
  actualizarVisibilidadConfigNotificacion();
}

function cargarMediosPagoTiendaEnUI() {
  const tieneNequi = document.getElementById('cfgTiendaTieneNequi');
  const tieneDaviplata = document.getElementById('cfgTiendaTieneDaviplata');
  const numeroNequi = document.getElementById('cfgTiendaNumeroNequi');
  const numeroDaviplata = document.getElementById('cfgTiendaNumeroDaviplata');
  const nombreTitular = document.getElementById('cfgTiendaNombreTitular');
  const tieneLlave = document.getElementById('cfgTiendaTieneLlave');
  const llavePago = document.getElementById('cfgTiendaLlavePago');
  if (!tieneNequi || !tieneDaviplata || !numeroNequi || !numeroDaviplata || !nombreTitular || !tieneLlave || !llavePago) {
    return;
  }
  const t = paymentConfigEstado.tienda;
  tieneNequi.checked = !!t.tieneNequi;
  tieneDaviplata.checked = !!t.tieneDaviplata;
  numeroNequi.value = t.numeroNequi || '';
  numeroDaviplata.value = t.numeroDaviplata || '';
  nombreTitular.value = t.nombreTitular || '';
  tieneLlave.checked = !!t.tieneLlave;
  llavePago.value = t.llavePago || '';
  limpiarErrorMediosPagoTienda();
  [tieneNequi, tieneDaviplata, tieneLlave].forEach((el) => {
    if (!el.dataset.bound) {
      el.dataset.bound = '1';
      el.onchange = () => actualizarVisibilidadMediosPagoTienda();
    }
  });
  actualizarVisibilidadMediosPagoTienda();
}

async function abrirConfigNotificacion() {
  await refrescarPaymentConfigDesdeServidor();
  actualizarAvisoModalConfigNotificacion();
  cargarConfigNotificacionEnUI();
  const modal = document.getElementById('modalConfigNotificacion');
  if (!modal) return;
  modal.style.display = 'flex';
}

function abrirConfigNotificacionParaNotificar(index, pedidoId, opciones) {
  notificacionEnCaminoPendienteTrasConfig = { index, pedidoId, opciones: opciones || {} };
  void abrirConfigNotificacion();
}

function cerrarConfigNotificacion() {
  notificacionEnCaminoPendienteTrasConfig = null;
  actualizarAvisoModalConfigNotificacion();
  limpiarErrorConfigNotificacion();
  cargarConfigNotificacionEnUI();
  const modal = document.getElementById('modalConfigNotificacion');
  if (!modal) return;
  modal.style.display = 'none';
}

function cerrarMenuUsuario() {
  const panel = document.getElementById('menuUsuarioPanel');
  const btn = document.getElementById('btnMenuUsuario');
  if (panel) panel.style.display = 'none';
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleMenuUsuario(ev) {
  if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
  const panel = document.getElementById('menuUsuarioPanel');
  const btn = document.getElementById('btnMenuUsuario');
  if (!panel || !btn) return;
  const abierto = panel.style.display === 'flex';
  panel.style.display = abierto ? 'none' : 'flex';
  btn.setAttribute('aria-expanded', abierto ? 'false' : 'true');
}

function paginaAppVisible(el) {
  if (!el) return false;
  const estilo = window.getComputedStyle(el);
  return estilo.display !== 'none' && estilo.visibility !== 'hidden';
}

/** Menú hamburguesa: vista principal (pedidos / mapa) y scroll al inicio. */
function menuIrAlInicio() {
  cerrarMenuUsuario();
  const pageHist = document.getElementById('pageHistorialEntregas');
  const pageUsers = document.getElementById('pageUsuariosRoles');
  if (paginaAppVisible(pageHist)) {
    cerrarPaginaHistorialEntregas();
  } else if (paginaAppVisible(pageUsers) || document.getElementById('preRestoreUsuariosRolesStyle')) {
    quitarEstiloPreRestoreUsuariosRoles();
    cerrarPaginaUsuariosRoles();
  } else {
    limpiarVistaAppSesion();
  }
  const activo = document.activeElement;
  if (activo && typeof activo.blur === 'function') activo.blur();
  scrollToTopApp();
}

function abrirConfigNotificacionDesdeMenu() {
  cerrarMenuUsuario();
  notificacionEnCaminoPendienteTrasConfig = null;
  void abrirConfigNotificacion();
}

async function guardarConfigNotificacionDesdeUI(mostrarMensaje = true) {
  const usarTienda = document.getElementById('cfgUsarMediosTienda');
  if (!usarTienda) return;

  const usarMediosTienda = !!usarTienda.checked;
  const personal = leerMediosPagoPersonalDesdeUI();
  if (!personal) return;

  if (!usarMediosTienda) {
    const errorCfg = mensajeErrorMediosPago(personal);
    if (errorCfg) {
      mostrarErrorConfigNotificacion(errorCfg);
      return;
    }
  } else if (!mediosPagoNotificacionListos(paymentConfigEstado.tienda)) {
    mostrarErrorConfigNotificacion(
      'La tienda aún no tiene medios de pago configurados. Pide al administrador que los complete en Usuarios y roles.'
    );
    return;
  }

  limpiarErrorConfigNotificacion();
  const pendiente = notificacionEnCaminoPendienteTrasConfig;
  notificacionEnCaminoPendienteTrasConfig = null;

  try {
    const data = await apiJson('/api/payment-config/me', {
      method: 'PUT',
      body: JSON.stringify({ personal, usarMediosTienda }),
    });
    paymentConfigEstado = {
      personal: parsearMediosPagoCliente(data.personal),
      usarMediosTienda: !!data.usarMediosTienda,
      tienda: parsearMediosPagoCliente(data.tienda),
      effective: parsearMediosPagoCliente(data.effective),
    };
    guardarPaymentConfigLocal();
  } catch (e) {
    mostrarErrorConfigNotificacion(String(e.message || e));
    if (pendiente) notificacionEnCaminoPendienteTrasConfig = pendiente;
    return;
  }

  actualizarAvisoModalConfigNotificacion();
  const modal = document.getElementById('modalConfigNotificacion');
  if (modal) modal.style.display = 'none';

  if (pendiente) {
    notificarEnCamino(pendiente.index, pendiente.pedidoId, pendiente.opciones);
    return;
  }

  cargarConfigNotificacionEnUI();
  if (mostrarMensaje) {
    mostrarToast('Tus medios de pago quedaron guardados.', 'success');
  }
}

async function guardarMediosPagoTiendaDesdeUI() {
  const tienda = leerMediosPagoTiendaDesdeUI();
  if (!tienda) return;
  const errorCfg = mensajeErrorMediosPago(tienda);
  if (errorCfg) {
    mostrarErrorMediosPagoTienda(errorCfg);
    return;
  }
  limpiarErrorMediosPagoTienda();
  try {
    const data = await apiJson('/api/payment-config/tienda', {
      method: 'PUT',
      body: JSON.stringify({ tienda }),
    });
    paymentConfigEstado.tienda = parsearMediosPagoCliente(data.tienda);
    guardarPaymentConfigLocal();
    mostrarToast('Medios de pago de la tienda guardados.', 'success');
    cargarMediosPagoTiendaEnUI();
  } catch (e) {
    mostrarErrorMediosPagoTienda(String(e.message || e));
  }
}

function construirBloquePagoNotificacion() {
  const cfg = obtenerMediosPagoListosParaNotificar();
  const lineas = [];
  const nom = cfg.nombreTitular ? ` (${cfg.nombreTitular})` : '';
  if (cfg.tieneNequi && cfg.numeroNequi) {
    lineas.push(`- *Nequi*: ${cfg.numeroNequi}${nom}`);
  }
  if (cfg.tieneDaviplata && cfg.numeroDaviplata) {
    lineas.push(`- *Daviplata*: ${cfg.numeroDaviplata}${nom}`);
  }
  if (cfg.tieneLlave && cfg.llavePago) {
    lineas.push(`- *Llave / Bre-B*: ${cfg.llavePago}`);
  }
  if (lineas.length === 0) {
    return 'El pago puede ser en *efectivo*. Si no tienes efectivo, avísame para indicarte cómo pagar por *Nequi*, *Daviplata* o por la *llave*.';
  }
  return (
    'El pago puede ser en *efectivo*. Si no tienes la plata en efectivo, puedes pagar por *Nequi*, *Daviplata* o por la *llave*:\n' +
    lineas.join('\n')
  );
}

/** Detecta si el pedido es un cambio (método o texto del formato). */
function pedidoEsCambioParaNotificacion(pedido) {
  if (!pedido) return false;
  if (String(pedido.metodoPagoEntrega || '') === 'es_cambio') return true;
  const texto = [
    pedido.textoOriginal,
    pedido.nombre,
    pedido.direccion,
    Array.isArray(pedido.productos) ? pedido.productos.join(' ') : '',
  ]
    .map((x) => String(x || ''))
    .join('\n');
  return /\bes\s+un\s+cambio\b|\bcambio\s+de\s+producto\b|\bpedido\s+de\s+cambio\b|\bpara\s+cambio\b/i.test(
    texto
  );
}

function montoACobrarParaNotificacionEnCamino(pedido) {
  if (!pedido) return 0;
  if (pedidoEsCambioParaNotificacion(pedido)) return 0;
  if (String(pedido.metodoPagoEntrega || '') === 'pagado_tienda') return 0;
  const n = parseInt(pedido.valor || 0, 10);
  return Number.isFinite(n) ? n : 0;
}

function normalizarTextoParaWhatsApp(texto) {
  return String(texto || '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[•·•]/g, '')
    .replace(/[^\x20-\x7E\u00A0-\u00FF\n\r\t]/g, '')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\r\n/g, '\n');
}

function copiarTextoAlPortapapeles(texto, mensajeExito) {
  const t = String(texto || '');
  if (!t) return Promise.resolve(false);
  const ok = () => {
    if (mensajeExito) mostrarToast(mensajeExito, 'success');
    return true;
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(t).then(ok, () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = t;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        const copiado = document.execCommand('copy');
        document.body.removeChild(ta);
        if (copiado) return ok();
      } catch (_e) {}
      return false;
    });
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = t;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const copiado = document.execCommand('copy');
    document.body.removeChild(ta);
    if (copiado) return Promise.resolve(ok());
  } catch (_e) {}
  return Promise.resolve(false);
}

function abrirWhatsAppConTexto(telefono, mensaje) {
  const limpio = String(telefono || '').replace(/\D/g, '');
  if (!limpio) return;
  const wa = limpio.startsWith('57') ? limpio : `57${limpio}`;
  const texto = encodeURIComponent(normalizarTextoParaWhatsApp(mensaje));
  const url = `https://api.whatsapp.com/send?phone=${wa}&text=${texto}&src=delivery&t=${Date.now()}`;
  window.open(url, '_blank');
}

/** Abre el chat de WhatsApp con el contacto, sin mensaje prellenado. */
function abrirWhatsAppChat(telefono) {
  const limpio = String(telefono || '').replace(/\D/g, '');
  if (!limpio) return;
  const wa = limpio.startsWith('57') ? limpio : `57${limpio}`;
  const ua = navigator.userAgent || '';
  const esMovil = /Android|iPhone|iPad|iPod|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  if (esMovil) {
    window.location.href = `whatsapp://send?phone=${wa}`;
    return;
  }
  window.open(`https://wa.me/${wa}`, '_blank');
}

/**
 * Intenta abrir WhatsApp en la app (móvil). En escritorio mantiene wa.me en pestaña nueva.
 */
function abrirWhatsAppPreferirApp(telefono, mensaje) {
  const limpio = String(telefono || '').replace(/\D/g, '');
  if (!limpio) return;
  const wa = limpio.startsWith('57') ? limpio : `57${limpio}`;
  const textoNorm = normalizarTextoParaWhatsApp(mensaje);
  const texto = encodeURIComponent(textoNorm);
  const ua = navigator.userAgent || '';
  const esMovil = /Android|iPhone|iPad|iPod|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  if (esMovil) {
    window.location.href = `whatsapp://send?phone=${wa}&text=${texto}`;
    return;
  }
  window.open(`https://wa.me/${wa}?text=${texto}`, '_blank');
}

// --- Teléfonos múltiples ---

const LONGITUD_TELEFONO_LOCAL = 10;

function claveUnicaTelefonoPedido(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (!d) return '';
  while (d.startsWith('57') && d.length > LONGITUD_TELEFONO_LOCAL) {
    d = d.slice(2);
  }
  return d;
}

function uniquificarTelefonosLista(lista) {
  const vistos = new Set();
  const out = [];
  for (const raw of Array.isArray(lista) ? lista : []) {
    const d = claveUnicaTelefonoPedido(raw);
    if (d.length !== LONGITUD_TELEFONO_LOCAL) continue;
    if (vistos.has(d)) continue;
    vistos.add(d);
    out.push(d);
  }
  return out;
}

function unirDigitosTelefonoSeparados(texto) {
  let unido = String(texto || '').replace(/[\u00A0\u202F\u2007\u2009]/g, ' ');
  let prev = '';
  while (unido !== prev) {
    prev = unido;
    // El espacio, el punto y los paréntesis unen un mismo celular.
    // El guión no se une aquí: separa dos números, como en 321 9740464 - 322 8891241.
    unido = unido.replace(/(\d)[\s.()]+(\d)/g, '$1$2');
  }
  return unido;
}

function normalizarCandidatoTelefono(digitos) {
  let d = String(digitos || '').replace(/\D/g, '');
  if (!d) return '';
  while (d.startsWith('57') && d.length > LONGITUD_TELEFONO_LOCAL) d = d.slice(2);
  return d;
}

function emitirCandidatoTelefono(candidatos, digitos) {
  const d = normalizarCandidatoTelefono(digitos);
  if (!d) return;
  if (d.length > LONGITUD_TELEFONO_LOCAL && d.length % LONGITUD_TELEFONO_LOCAL === 0) {
    for (let i = 0; i < d.length; i += LONGITUD_TELEFONO_LOCAL) {
      candidatos.push(d.slice(i, i + LONGITUD_TELEFONO_LOCAL));
    }
    return;
  }
  candidatos.push(d);
}

function partirCandidatosTelefono(raw) {
  const texto = String(raw || '').replace(/[\u00A0\u202F\u2007\u2009]/g, ' ').trim();
  if (!texto) return [];
  // Cualquier signo entre dígitos (punto, coma, punto y coma, paréntesis, guión, etc.)
  // solo separa cifras: se juntan hasta armar cada celular.
  const grupos = texto.match(/\d+/g) || [];
  const candidatos = [];
  let acumulado = '';
  const cerrarAcumulado = () => {
    if (!acumulado) return;
    emitirCandidatoTelefono(candidatos, acumulado);
    acumulado = '';
  };
  for (const grupo of grupos) {
    if (!grupo) continue;
    if (!acumulado) {
      const solo = normalizarCandidatoTelefono(grupo);
      if (solo.length === LONGITUD_TELEFONO_LOCAL) {
        candidatos.push(solo);
        continue;
      }
      if (grupo.length > LONGITUD_TELEFONO_LOCAL && normalizarCandidatoTelefono(grupo).length % LONGITUD_TELEFONO_LOCAL === 0) {
        emitirCandidatoTelefono(candidatos, grupo);
        continue;
      }
      acumulado = grupo;
      continue;
    }
    const junto = acumulado + grupo;
    const normalizado = normalizarCandidatoTelefono(junto);
    if (normalizado.length === LONGITUD_TELEFONO_LOCAL) {
      candidatos.push(normalizado);
      acumulado = '';
      continue;
    }
    if (normalizado.length < LONGITUD_TELEFONO_LOCAL) {
      acumulado = junto;
      continue;
    }
    cerrarAcumulado();
    const solo = normalizarCandidatoTelefono(grupo);
    if (solo.length === LONGITUD_TELEFONO_LOCAL) candidatos.push(solo);
    else acumulado = grupo;
  }
  cerrarAcumulado();
  return candidatos;
}

function digitosTelefonoEncontrados(raw) {
  return partirCandidatosTelefono(raw).filter((d) => d.length >= 7 && d.length <= 15);
}

function normalizarTelefonosDesdeTexto(raw) {
  return uniquificarTelefonosLista(partirCandidatosTelefono(raw));
}

function telefonosDesdeCampoEdicion(texto) {
  const n = normalizarTelefonosDesdeTexto(texto);
  if (n.length) return n;
  let d = String(texto || '').replace(/\D/g, '');
  if (!d) return [];
  while (d.startsWith('57') && d.length > LONGITUD_TELEFONO_LOCAL && d.length % LONGITUD_TELEFONO_LOCAL !== 0) {
    d = d.slice(2);
  }
  if (d.length >= LONGITUD_TELEFONO_LOCAL && d.length % LONGITUD_TELEFONO_LOCAL === 0) {
    const bloques = [];
    for (let i = 0; i < d.length; i += LONGITUD_TELEFONO_LOCAL) {
      bloques.push(d.slice(i, i + LONGITUD_TELEFONO_LOCAL));
    }
    return uniquificarTelefonosLista(bloques);
  }
  return n;
}

function digitosTelefonoLocalCelular(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('57') && d.length > LONGITUD_TELEFONO_LOCAL) {
    d = d.slice(2);
  }
  return d;
}

function analizarTelefonoLocalCelular(raw) {
  const digitos = digitosTelefonoLocalCelular(raw);
  const esperado = LONGITUD_TELEFONO_LOCAL;
  const rawTxt = String(raw || '').trim();
  if (!digitos) {
    return {
      valido: false,
      digitos: '',
      raw: rawTxt,
      cantidad: 0,
      tipo: 'faltan',
      diferencia: esperado,
      mensaje: `Pedido sin teléfono detectado: faltan ${esperado} números (deben ser ${esperado}).`,
    };
  }
  if (digitos.length < esperado) {
    const falta = esperado - digitos.length;
    return {
      valido: false,
      digitos,
      raw: rawTxt,
      cantidad: digitos.length,
      tipo: 'faltan',
      diferencia: falta,
      mensaje: `Teléfono con ${digitos.length} números: faltan ${falta} (deben ser ${esperado}). Número detectado: ${digitos}.`,
    };
  }
  if (digitos.length > esperado) {
    const sobra = digitos.length - esperado;
    return {
      valido: false,
      digitos,
      raw: rawTxt,
      cantidad: digitos.length,
      tipo: 'sobran',
      diferencia: sobra,
      mensaje: `Teléfono con ${digitos.length} números: sobran ${sobra} (deben ser ${esperado}). Número detectado: ${digitos}.`,
    };
  }
  return { valido: true, digitos, raw: rawTxt, cantidad: digitos.length };
}

function construirAvisoTelefonoDesdeCampos(campos) {
  const lista =
    Array.isArray(campos?.telefonos) && campos.telefonos.length
      ? campos.telefonos
      : campos?.telefono
        ? [campos.telefono]
        : [];
  if (!lista.length) {
    const analisis = analizarTelefonoLocalCelular('');
    return {
      mensaje: analisis.mensaje,
      tipo: analisis.tipo,
      diferencia: analisis.diferencia,
      digitos: analisis.digitos,
      raw: analisis.raw,
    };
  }
  const invalidos = lista.map((t) => analizarTelefonoLocalCelular(t)).filter((a) => !a.valido);
  if (!invalidos.length) return null;
  const primero = invalidos[0];
  const extra =
    invalidos.length > 1 ? ` (${invalidos.length} números con problema en el pedido)` : '';
  return {
    mensaje: primero.mensaje + extra,
    tipo: primero.tipo,
    diferencia: primero.diferencia,
    digitos: primero.digitos,
    raw: primero.raw,
  };
}

function sincronizarAvisoTelefonoPedido(pedido) {
  if (!pedido) return;
  const campos = {
    telefono: pedido.telefono,
    telefonos: obtenerTelefonosPedido(pedido),
  };
  const aviso = construirAvisoTelefonoDesdeCampos(campos);
  if (aviso) pedido.avisoTelefono = aviso;
  else delete pedido.avisoTelefono;
}

function construirMensajeNotificarVendedorTelefono(pedido) {
  const aviso = pedido?.avisoTelefono;
  if (!aviso) return '';
  const idPedido = pedido.id != null ? pedido.id : 'N/A';
  const detalle =
    aviso.tipo === 'sobran'
      ? `Sobran ${aviso.diferencia} número(s).`
      : aviso.digitos
        ? `Faltan ${aviso.diferencia} número(s).`
        : 'Falta el número de teléfono.';
  const numero = aviso.digitos ? `\nTeléfono: ${aviso.digitos}` : '';
  return `Pedido #${idPedido}\n${detalle}${numero}`;
}

function actualizarBannerAvisosTelefono() {
  const host = document.getElementById('bannerAvisosTelefono');
  if (!host) return;
  const tid = String(tiendaActivaId || TIENDA_DEFAULT_ID);
  const pendientes = pedidos.filter((p) => {
    if (!p || !p.avisoTelefono || p.cancelado) return false;
    if (esSesionMensajero()) return true;
    return idTiendaPedido(p) === tid;
  });
  if (!pendientes.length) {
    host.style.display = 'none';
    host.innerHTML = '';
    return;
  }
  host.style.display = 'flex';
  host.innerHTML = pendientes
    .map((p) => {
      const id = p.id;
      const msg = String(p.avisoTelefono.mensaje || 'Teléfono incorrecto.');
      const titulo = `Pedido #${id}: ${msg}`;
      return (
        '<div class="banner-aviso-telefono-item" data-pedido-id="' +
        id +
        '">' +
        '<p class="banner-aviso-telefono-texto"><strong>Pedido #' +
        id +
        ':</strong> ' +
        msg.replace(/</g, '&lt;') +
        '</p>' +
        '<div class="banner-aviso-telefono-acciones">' +
        '<button type="button" class="btn-primary" onclick="notificarVendedorTelefonoInvalido(' +
        id +
        ')">' +
        uiIcon('message-circle') +
        ' Notificar al vendedor</button>' +
        '<button type="button" class="banner-aviso-telefono-cerrar" onclick="descartarAvisoTelefonoPedido(' +
        id +
        ')" aria-label="Cerrar aviso">×</button>' +
        '</div></div>'
      );
    })
    .join('');
}

const UMBRAL_M_MISMA_UBICACION = 30;
const ASPECTOS_COINCIDENCIA_PEDIDO = ['nombre', 'teléfono', 'dirección', 'ubicación'];

function normalizarTextoComparacionPedido(valor) {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function coordsComparacionPedido(pedido) {
  if (pedidoTieneCoordsValidas(pedido)) {
    return { lat: Number(pedido.coords.lat), lng: Number(pedido.coords.lng) };
  }
  const extraidas = pedido && pedido.mapUrl ? extraerCoordenadas(pedido.mapUrl) : null;
  if (extraidas && estaEnZonaOperacion(extraidas)) return extraidas;
  return null;
}

function etiquetaPedidoCoincidencia(pedido) {
  if (!pedido) return '';
  if (esSesionMensajero()) return `${nombreTiendaDePedido(pedido)} #${pedido.id}`;
  return `#${pedido.id}`;
}

function listarEtiquetasPedidosCoincidencia(lista) {
  const etiquetas = (lista || []).map(etiquetaPedidoCoincidencia).filter(Boolean);
  if (etiquetas.length <= 1) return etiquetas[0] || '';
  if (etiquetas.length === 2) return `${etiquetas[0]} y ${etiquetas[1]}`;
  return `${etiquetas.slice(0, -1).join(', ')} y ${etiquetas[etiquetas.length - 1]}`;
}

function listarAspectosCoincidencia(aspectos) {
  const lista = ASPECTOS_COINCIDENCIA_PEDIDO.filter((a) => (aspectos || []).includes(a));
  if (lista.length <= 1) return lista[0] || '';
  if (lista.length === 2) return `${lista[0]} y ${lista[1]}`;
  return `${lista.slice(0, -1).join(', ')} y ${lista[lista.length - 1]}`;
}

function pedidosParaCompararCoincidencias() {
  return pedidosVistaOperacion().filter((p) => p && !p.cancelado);
}

function agruparPedidosPorClaveCoincidencia(lista, claveDePedido) {
  const mapa = new Map();
  for (const pedido of lista) {
    const claves = claveDePedido(pedido);
    for (const clave of claves) {
      if (!clave) continue;
      if (!mapa.has(clave)) mapa.set(clave, []);
      mapa.get(clave).push(pedido);
    }
  }
  return [...mapa.values()].filter((grupo) => grupo.length >= 2);
}

function agruparPedidosPorUbicacionCoincidente(lista) {
  const conCoords = lista
    .map((pedido) => ({ pedido, coords: coordsComparacionPedido(pedido) }))
    .filter((item) => item.coords);
  const parent = conCoords.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => {
    a = find(a);
    b = find(b);
    if (a !== b) parent[b] = a;
  };
  for (let i = 0; i < conCoords.length; i++) {
    for (let j = i + 1; j < conCoords.length; j++) {
      const d = distanciaMetrosEntreCoords(
        conCoords[i].coords.lat,
        conCoords[i].coords.lng,
        conCoords[j].coords.lat,
        conCoords[j].coords.lng
      );
      if (d <= UMBRAL_M_MISMA_UBICACION) union(i, j);
    }
  }
  const grupos = new Map();
  for (let i = 0; i < conCoords.length; i++) {
    const raiz = find(i);
    if (!grupos.has(raiz)) grupos.set(raiz, []);
    grupos.get(raiz).push(conCoords[i].pedido);
  }
  return [...grupos.values()].filter((grupo) => grupo.length >= 2);
}

function claveGrupoCoincidencia(grupo) {
  return grupo
    .map((p) => clavePedido(p))
    .filter(Boolean)
    .sort()
    .join('|');
}

function detectarCoincidenciasPedidos() {
  const lista = pedidosParaCompararCoincidencias();
  const gruposPorClave = new Map();
  const agregarGrupo = (grupo, aspecto) => {
    const unicos = [];
    const vistos = new Set();
    for (const pedido of grupo) {
      const clave = clavePedido(pedido);
      if (!clave || vistos.has(clave)) continue;
      vistos.add(clave);
      unicos.push(pedido);
    }
    if (unicos.length < 2) return;
    unicos.sort((a, b) => Number(a.id) - Number(b.id) || String(idTiendaPedido(a)).localeCompare(String(idTiendaPedido(b))));
    const clave = claveGrupoCoincidencia(unicos);
    if (!gruposPorClave.has(clave)) {
      gruposPorClave.set(clave, { pedidos: unicos, aspectos: [] });
    }
    const actual = gruposPorClave.get(clave);
    if (!actual.aspectos.includes(aspecto)) actual.aspectos.push(aspecto);
  };

  for (const grupo of agruparPedidosPorClaveCoincidencia(lista, (p) => {
    const nombre = normalizarTextoComparacionPedido(p.nombre);
    return nombre && nombre !== 'no especificado' ? [`n:${nombre}`] : [];
  })) {
    agregarGrupo(grupo, 'nombre');
  }
  for (const grupo of agruparPedidosPorClaveCoincidencia(lista, (p) =>
    obtenerTelefonosPedido(p).map((tel) => `t:${tel}`)
  )) {
    agregarGrupo(grupo, 'teléfono');
  }
  for (const grupo of agruparPedidosPorClaveCoincidencia(lista, (p) => {
    const dir = normalizarTextoComparacionPedido(p.direccion);
    return dir && dir !== 'no especificada' ? [`d:${dir}`] : [];
  })) {
    agregarGrupo(grupo, 'dirección');
  }
  for (const grupo of agruparPedidosPorUbicacionCoincidente(lista)) {
    agregarGrupo(grupo, 'ubicación');
  }

  const grupos = [...gruposPorClave.values()].map((g) => ({
    pedidos: g.pedidos,
    aspectos: ASPECTOS_COINCIDENCIA_PEDIDO.filter((a) => g.aspectos.includes(a)),
  }));
  grupos.sort((a, b) => Number(a.pedidos[0].id) - Number(b.pedidos[0].id));

  const porClave = new Map();
  for (const grupo of grupos) {
    for (const pedido of grupo.pedidos) {
      const clave = clavePedido(pedido);
      if (!porClave.has(clave)) porClave.set(clave, []);
      const otros = grupo.pedidos.filter((p) => clavePedido(p) !== clave);
      porClave.get(clave).push({ otros, aspectos: grupo.aspectos });
    }
  }
  return { grupos, porClave };
}

function htmlCoincidenciasPedido(pedido, coincidencias) {
  const clave = clavePedido(pedido);
  const items = coincidencias && clave ? coincidencias.porClave.get(clave) : null;
  if (!items || !items.length) return '';
  const lineas = items.map((item) => {
    const otros = listarEtiquetasPedidosCoincidencia(item.otros);
    const aspectos = listarAspectosCoincidencia(item.aspectos);
    return `Coincide con ${otros} en ${aspectos}.`;
  });
  return `<div class="pedido-coincidencias">${lineas.map((t) => escapeHtmlTexto(t)).join('<br>')}</div>`;
}

function actualizarBannerPedidosCoincidentes(coincidencias) {
  const host = document.getElementById('bannerPedidosCoincidentes');
  if (!host) return;
  const datos = coincidencias || detectarCoincidenciasPedidos();
  if (!datos.grupos.length) {
    host.style.display = 'none';
    host.innerHTML = '';
    return;
  }
  host.style.display = 'block';
  host.innerHTML =
    '<div class="banner-pedidos-coincidentes-caja">' +
    '<p class="banner-pedidos-coincidentes-titulo">Pedidos con datos iguales</p>' +
    '<ul class="banner-pedidos-coincidentes-lista">' +
    datos.grupos
      .map((grupo) => {
        const pedidosTxt = listarEtiquetasPedidosCoincidencia(grupo.pedidos);
        const aspectos = listarAspectosCoincidencia(grupo.aspectos);
        return `<li>Pedidos ${escapeHtmlTexto(pedidosTxt)} coinciden en ${escapeHtmlTexto(aspectos)}.</li>`;
      })
      .join('') +
    '</ul></div>';
}

function descartarAvisoTelefonoPedido(pedidoId) {
  const pedido = pedidoVistaPorId(pedidoId);
  if (!pedido) return;
  delete pedido.avisoTelefono;
  guardarPedidos();
  actualizarBannerAvisosTelefono();
}

function notificarVendedorTelefonoInvalido(pedidoId) {
  const pedido = pedidoVistaPorId(pedidoId);
  if (!pedido || !pedido.avisoTelefono) {
    mostrarToast('No hay aviso de teléfono para este pedido.', 'warning');
    return;
  }
  const mensaje = construirMensajeNotificarVendedorTelefono(pedido);
  const wa = avisarSiFaltaTelefonoTienda(pedido);
  if (!wa) return;
  void copiarTextoAlPortapapeles(mensaje, 'Mensaje copiado. Pégalo en el chat del vendedor.').then((copiado) => {
    if (copiado) abrirWhatsAppChat(wa);
  });
}

function textoCrudoTelefonosPedido(pedido) {
  if (!pedido) return '';
  const partes = [];
  if (Array.isArray(pedido.telefonos) && pedido.telefonos.length) {
    partes.push(pedido.telefonos.join(' '));
  }
  if (pedido.telefono) partes.push(String(pedido.telefono));
  return partes.join(' ').trim();
}

/** Sin ningún dígito. Un número corto o largo no cuenta como “sin número”. */
function pedidoSinNumeroTelefono(pedido) {
  const texto = textoCrudoTelefonosPedido(pedido);
  if (!texto) return true;
  if (digitosTelefonoEncontrados(texto).length) return false;
  return !digitosTelefonoLocalCelular(texto);
}

/** No hay un celular de 10 dígitos con el que se pueda notificar al cliente. */
function pedidoSinTelefonoParaNotificar(pedido) {
  return obtenerTelefonosPedido(pedido).length === 0;
}

function obtenerTelefonosPedido(pedido) {
  if (!pedido) return [];
  const partes = [];
  if (Array.isArray(pedido.telefonos) && pedido.telefonos.length) {
    partes.push(pedido.telefonos.join(' '));
  }
  if (pedido.telefono) partes.push(String(pedido.telefono));
  return uniquificarTelefonosLista(normalizarTelefonosDesdeTexto(partes.join(' ')));
}

function textoTelefonosPedidoParaUI(pedido) {
  const tels = obtenerTelefonosPedido(pedido);
  if (tels.length === 0) return '';
  return tels.join(' - ');
}

function textoTelefonosPedidoParaInput(pedido) {
  // Para inputs conviene un separador "pegable" y fácil de editar.
  return textoTelefonosPedidoParaUI(pedido);
}

function htmlTelefonosPedidoParaTarjeta(pedido) {
  const tels = obtenerTelefonosPedido(pedido);
  if (tels.length) return tels.join(' - ');
  const raw = digitosTelefonoLocalCelular(pedido && pedido.telefono);
  return raw || '';
}

function claveTelefonoNotificacion(tel) {
  return claveUnicaTelefonoPedido(tel);
}

function obtenerTelefonosNotificadosEnCamino(pedido) {
  if (!Array.isArray(pedido?.telefonosNotificadosEnCamino)) return [];
  return pedido.telefonosNotificadosEnCamino.map(claveTelefonoNotificacion).filter(Boolean);
}

function registrarTelefonoNotificadoEnCamino(pedido, tel) {
  const key = claveTelefonoNotificacion(tel);
  if (!key || !pedido) return;
  if (!Array.isArray(pedido.telefonosNotificadosEnCamino)) pedido.telefonosNotificadosEnCamino = [];
  if (!pedido.telefonosNotificadosEnCamino.includes(key)) {
    pedido.telefonosNotificadosEnCamino.push(key);
  }
}

function obtenerTelefonosPendientesNotificacionEnCamino(pedido) {
  const todos = obtenerTelefonosPedido(pedido);
  const hechos = new Set(obtenerTelefonosNotificadosEnCamino(pedido));
  return todos.filter((t) => !hechos.has(claveTelefonoNotificacion(t)));
}

function tieneNotificacionEnCaminoParcial(pedido) {
  const todos = obtenerTelefonosPedido(pedido);
  const pendientes = obtenerTelefonosPendientesNotificacionEnCamino(pedido);
  return todos.length > 1 && pendientes.length > 0 && pendientes.length < todos.length;
}

function limpiarNotificacionEnCaminoPedido(pedido) {
  if (!pedido) return;
  pedido.notificadoEnCamino = false;
  pedido.telefonosNotificadosEnCamino = [];
}

function completarNotificacionEnCaminoPedido(pedido) {
  if (!pedido) return;
  pedido.notificadoEnCamino = true;
  if (pedido.id != null) marcarPedidoNotificadoEnSesion(pedido);
}

function seleccionarTelefonoConModal(tels, titulo, onElegir) {
  const telefonos = uniquificarTelefonosLista(tels);
  if (telefonos.length === 0) {
    mostrarAvisoEnApp('No hay número de teléfono disponible', titulo || 'Contacto');
    return;
  }
  if (telefonos.length === 1) {
    if (typeof onElegir === 'function') onElegir(telefonos[0], 0, telefonos);
    return;
  }
  const a = telefonos[0];
  const b = telefonos[1];
  const esNotificar = /notific/i.test(String(titulo || ''));
  mostrarModalDecision({
    titulo: titulo || 'Contacto',
    texto: esNotificar ? '¿A cuál número deseas notificar?' : '¿A cuál número deseas llamar o escribir?',
    textoConfirmar: a,
    claseConfirmar: 'btn-primary',
    textoSecundario: b,
    claseSecundario: 'btn-info',
    textoCancelar: 'Cancelar',
    onConfirmar: () => typeof onElegir === 'function' && onElegir(a, 0, telefonos),
    onSecundario: () => typeof onElegir === 'function' && onElegir(b, 1, telefonos),
    onCancelar: () => {}
  });
}

function pedidoNuevoBase() {
  return {
    tiendaId: String(tiendaActivaId || TIENDA_DEFAULT_ID),
    storageId: siguienteIdAlmacen(),
    assignedTo: null,
    createdBy: null,
    enCurso: false,
    haSidoEnrutado: false,
    posicionPendiente: null,
    entregado: false,
    noEntregado: false,
    envioRecogido: false,
    notificadoEnCamino: false,
    llegoDestino: false,
    cancelado: false,
    metodoPagoEntrega: '',
    montoNequi: 0,
    montoDaviplata: 0,
    montoEfectivo: 0
  };
}

function ajustarMapaConReintentos() {
  if (!mapa) return;
  const elMapa = document.getElementById('mapa');
  if (!elMapa) return;

  // Fuerza dimensiones mínimas en móviles cuando el layout flex aún no termina de calcular.
  if (elMapa.clientHeight < 240) {
    elMapa.style.minHeight = '320px';
  }

  [0, 120, 280, 500, 900].forEach(ms => {
    setTimeout(() => {
      if (!mapa) return;
      mapa.invalidateSize();
    }, ms);
  });
}

let leafletCargaPromise = null;

function cargarLeaflet() {
  if (typeof L !== 'undefined') return Promise.resolve();
  if (leafletCargaPromise) return leafletCargaPromise;
  leafletCargaPromise = new Promise((resolve, reject) => {
    const cssId = 'leafletCssLazy';
    if (!document.getElementById(cssId)) {
      const css = document.createElement('link');
      css.id = cssId;
      css.rel = 'stylesheet';
      css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(css);
    }
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('No se pudo cargar el mapa'));
    document.head.appendChild(s);
  });
  return leafletCargaPromise;
}

function uiIcon(nombre) {
  return typeof iconoUi === 'function' ? iconoUi(nombre) : '';
}

async function initMap() {
  if (mapa || !document.getElementById('mapa')) return;
  try {
    await cargarLeaflet();
  } catch (e) {
    console.error(e);
    return;
  }
  if (typeof L === 'undefined' || mapa) return;
  mapa = L.map('mapa').setView([4.6097, -74.0817], 12);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19
  }).addTo(mapa);
  actualizarMarcadores();

  const elMapa = document.getElementById('mapa');
  if (elMapa && typeof ResizeObserver !== 'undefined') {
    const obs = new ResizeObserver(() => {
      if (mapa) mapa.invalidateSize();
    });
    obs.observe(elMapa);
  }

  // En móviles Leaflet puede calcular mal dimensiones iniciales dentro de layouts flex.
  ajustarMapaConReintentos();
  window.addEventListener('resize', () => {
    if (!mapa) return;
    ajustarMapaConReintentos();
  });
  window.addEventListener('orientationchange', () => {
    if (!mapa) return;
    ajustarMapaConReintentos();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ajustarMapaConReintentos();
  });
}

function limpiarTimestampsChat(texto) {
  let t = String(texto || '')
    .replace(/\u200E|\u200F|\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/\r\n/g, '\n');
  // [1:01 p. m., 24/3/2026] Valero Storee: al inicio de línea (cualquier longitud entre [ ])
  t = t.replace(/^\s*\[[^\]]+\]\s*[^:]+:\s*/gm, '');
  // Mismo patrón si quedó pegado a mitad de línea
  t = t.replace(/\s*\[[^\]]+\]\s*[^:]+:\s*/g, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

function patronUrlMapsRegexGlobal() {
  return /https?:\/\/(?:(?:www\.)?google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl|(?:www\.)?goo\.gl\/maps|maps\.apple\.com|maps\.apple)[^\s\n]*/gi;
}

function patronUrlMapsRegexUna() {
  return /https?:\/\/(?:(?:www\.)?google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl|(?:www\.)?goo\.gl\/maps|maps\.apple\.com|maps\.apple)[^\s\n]*/i;
}

function extraerTodasLasUrlsMapsEnTexto(texto) {
  const re = patronUrlMapsRegexGlobal();
  return [...String(texto || '').matchAll(re)].map(m => m[0].trim());
}

function elegirUrlMapsParaBloque(textoCompletoLimpio, bloque, indiceBloque, urlsGlobal) {
  const enBloque = bloque.match(patronUrlMapsRegexUna());
  if (enBloque) return enBloque[0].trim();
  if (urlsGlobal.length === 0) return '';
  if (urlsGlobal.length === 1) return urlsGlobal[0];

  // Si el bloque está numerado ("3:"), intenta escoger la URL que esté dentro de ese bloque
  // en el texto completo. Esto evita confusiones cuando hay URLs extra o el chat repite "N:".
  const numMatch = String(bloque || '').match(/(^|\n)\s*(\d+):\s*(\n|$)/m);
  if (numMatch && numMatch[2]) {
    const n = numMatch[2];
    const reInicio = new RegExp(`(^|\\n)\\s*${n}:\\s*(\\n|$)`, 'g');
    // Tomar el último inicio "n:" antes del bloque (si el chat repite "n:" varias veces).
    let inicioIdx = -1;
    let mm;
    while ((mm = reInicio.exec(textoCompletoLimpio))) inicioIdx = mm.index;
    if (inicioIdx >= 0) {
      const resto = textoCompletoLimpio.slice(inicioIdx);
      const mNext = resto.match(/\n\s*\d+:\s*(\n|$)/);
      const segmento = mNext ? resto.slice(0, mNext.index) : resto;
      const urlEnSegmento = segmento.match(patronUrlMapsRegexUna());
      if (urlEnSegmento) return urlEnSegmento[0].trim();
    }
  }

  // Respaldo: por índice del bloque dentro de las URLs globales.
  if (indiceBloque < urlsGlobal.length) return urlsGlobal[indiceBloque];
  const prefijo = bloque.split(/Para\s+agilizar/i)[0] || bloque;
  const muestra = prefijo.trim().slice(0, 200);
  const posBloque = muestra.length >= 20 ? textoCompletoLimpio.indexOf(muestra.slice(0, 40)) : -1;
  const corte = posBloque >= 0 ? textoCompletoLimpio.slice(0, posBloque + 1) : textoCompletoLimpio;
  let mejor = '';
  let mejorPos = -1;
  for (const u of urlsGlobal) {
    const p = corte.lastIndexOf(u);
    if (p > mejorPos) {
      mejorPos = p;
      mejor = u;
    }
  }
  if (mejor) return mejor;
  return urlsGlobal[Math.min(indiceBloque, urlsGlobal.length - 1)] || urlsGlobal[0];
}

function generarPedidoId(numeroPedido) {
  const tid = String(tiendaActivaId || TIENDA_DEFAULT_ID);
  const deTienda = pedidos.filter((p) => idTiendaPedido(p) === tid);
  const n = Number(numeroPedido);
  const ocupadoEnTienda = (id) => deTienda.some((p) => Number(p.id) === Number(id));
  if (Number.isFinite(n) && n > 0 && !ocupadoEnTienda(n)) return n;
  return Math.max(0, ...deTienda.map((p) => Number(p.id) || 0)) + 1;
}

/**
 * WhatsApp suele envolver etiquetas en *negrita* y usar "Dirección de entrega:", "Teléfono de contacto:", etc.
 * Sin esto los regex no encuentran el ':' donde lo esperan o quedan asteriscos en medio.
 */
function normalizarTextoParaExtraerPedido(s) {
  let t = String(s || '')
    .replace(/\uFF1A/g, ':')
    .replace(/\r\n/g, '\n');
  for (let i = 0; i < 6; i++) {
    const next = t.replace(/\*([^*\n]+)\*/g, '$1');
    if (next === t) break;
    t = next;
  }
  for (let i = 0; i < 6; i++) {
    const next = t.replace(/_([^_\n]+)_/g, '$1');
    if (next === t) break;
    t = next;
  }
  t = t.replace(/^\*+\s*/gm, '').replace(/\s*\*+$/gm, '');
  return t;
}

/** Delimitador de siguiente campo en plantillas de pedido (tras normalizar). */
const _RE_TONO_PIEL = '(?:\\u{1F3FB}|\\u{1F3FC}|\\u{1F3FD}|\\u{1F3FE}|\\u{1F3FF})?';
const _RE_EMOJI_NOMBRE = `🙋${_RE_TONO_PIEL}`;
const _RE_FIN_CAMPO_PEDIDO =
  `(?=${_RE_EMOJI_NOMBRE}|📲|💰|Nombre\\b|Tel[ée]fono|Celular|WhatsApp|M[oó]vil\\b|Producto\\b|Pedido\\b|(?:\\*|\\s)*¿?\\s*Todo\\s+en\\s+orden|Para agilizar|Env[ií]o|https?:|$)`;

/** Tras "Nombre:" puede venir dirección antes que teléfono; sin 📍/Dirección el capture se come ese bloque. */
const _RE_FIN_TRAS_NOMBRE = _RE_FIN_CAMPO_PEDIDO.replace(
  /\|\$\)/,
  '|📍|(?:(?:Direcci[oó]n|Ubicaci[oó]n|Direccion)\\b)|$)'
);

function extraerProductosLineasTrasEncabezado(b) {
  return extraerProductosSoloDelBloque(b);
}

/**
 * Si no hubo cifras en los patrones principales, busca un monto solo en líneas de valor/recaudo.
 * Evita el primer $ del texto (suele ser Envío ~12.000) cuando el valor a recoger es 0 o texto.
 */
function extraerMontoValorRespaldoSinEnvio(bloque) {
  const lineas = String(bloque || '').split('\n');
  const reEtiqueta = new RegExp(
    '^(?:💰\\s*)?(?:Valor\\s+a\\s+pagar|Valor\\s+a\\s+recoger|A\\s+recoger|Valor|Total|Por\\s+cobrar|Pago|Recaudo)\\b',
    'i'
  );
  for (const raw of lineas) {
    const L = raw.trim();
    if (!L) continue;
    if (/^(?:💰\s*)?Env[ií]o\b/i.test(L)) continue;
    const idxColon = L.indexOf(':');
    if (idxColon > 0 && /\benv[ií]o\b/i.test(L.slice(0, idxColon))) continue;
    if (!reEtiqueta.test(L)) continue;
    const mDolar = L.match(/\$\s*([\d.,]+)/);
    if (mDolar) {
      const d = mDolar[1].replace(/[^\d]/g, '');
      if (d !== '') return d;
    }
    const mCol = L.match(/:\s*([\d.,]+)\s*$/);
    if (mCol) {
      const d = mCol[1].replace(/[^\d]/g, '');
      if (d !== '') return d;
    }
  }
  return null;
}

function esValorNombrePedidoInvalido(raw) {
  const nombre = String(raw || '').trim();
  if (!nombre) return true;
  if (/^[\s:.\-_/]+$/.test(nombre)) return true;
  const L = quitarPrefijoEmojiLinea(nombre);
  if (!L) return true;
  if (esLineaResiduoGuiaNoProducto(nombre) || esLineaResiduoGuiaNoProducto(L)) return true;
  if (/n[uú]mero\s+de\s+celular/i.test(L)) return true;
  if (/para poder contactarte/i.test(L)) return true;
  if (/valor\s+a\s+pagar/i.test(L)) return true;
  if (/horario\s+de\s+entrega/i.test(L)) return true;
  if (/^(?:📲|💰|📍|🕚|🎯)/.test(nombre)) return true;
  if (/:\s*$/.test(L) && /^(?:nombre|tel[ée]fono|celular|whatsapp|direcci[oó]n|ubicaci[oó]n|valor|producto)/i.test(L)) {
    return true;
  }
  return false;
}

function limpiarDireccionExtraidaPedido(raw) {
  let d = String(raw || '').trim();
  if (!d) return '';
  d = d.replace(/\uFE0F/g, '');
  d = d.replace(/^📍\s*/u, '');
  d = d.replace(
    /^Direcci[oó]n\s+completa\s*\(\s*con\s+barrio\s+y\s+localidad\s*\)\s*:?\s*/i,
    ''
  );
  d = d.replace(/^Direcci[oó]n\s+completa\s*:?\s*/i, '');
  d = d.replace(/^Direcci[oó]n\s*:?\s*/i, '');
  d = d.replace(/^Ubicaci[oó]n\s*:?\s*/i, '');
  d = d.replace(/^\(\s*con\s+barrio\s+y\s+localidad\s*\)\s*:?\s*/i, '');
  d = d.replace(/\s+/g, ' ').trim();
  if (/^direcci[oó]n\s+completa\b/i.test(d) && !/\d/.test(d) && d.length < 90) return '';
  return d;
}

function limpiarNombreExtraidoPedido(raw) {
  const nombre = String(raw || '')
    .trim()
    .split('\n')[0]
    .trim();
  if (esValorNombrePedidoInvalido(nombre)) return '';
  return nombre;
}

function extraerCamposPedido(bloque) {
  const b = normalizarTextoParaExtraerPedido(bloque);
  const finCampo = _RE_FIN_CAMPO_PEDIDO;

  let direccion = '';
  const dirPatrones = [
    // Con dos puntos: "📍 Dirección: …" / "📍 …:"
    new RegExp(`📍[^:\\n]*:\\s*([\\s\\S]*?)${finCampo}`, 'iu'),
    new RegExp(
      `(?:Direcci[oó]n\\s+completa|Direcci[oó]n|Ubicaci[oó]n|Direccion)[^:\\n]*:\\s*([\\s\\S]*?)${finCampo}`,
      'iu'
    ),
    // Sin dos puntos (formato WhatsApp): "📍 Dirección completa barrio …\nKR …"
    new RegExp(
      `📍\\s*(?:Direcci[oó]n(?:\\s+completa)?|Ubicaci[oó]n)?\\s*([\\s\\S]*?)${finCampo}`,
      'iu'
    ),
    new RegExp(
      `(?:Direcci[oó]n\\s+completa|Direcci[oó]n|Ubicaci[oó]n)\\b\\s+([\\s\\S]*?)${finCampo}`,
      'iu'
    ),
  ];
  for (const re of dirPatrones) {
    const m = b.match(re);
    if (m && m[1]) {
      direccion = limpiarDireccionExtraidaPedido(m[1].trim().replace(/\n\s*/g, ' ').trim());
      if (direccion) break;
    }
  }

  let nombre = '';
  const finNombre = _RE_FIN_TRAS_NOMBRE;
  const nomPatrones = [
    new RegExp(`${_RE_EMOJI_NOMBRE}[^:\\n]*:\\s*([\\s\\S]*?)${finNombre}`, 'iu'),
    // Sin dos puntos: "🙋🏻 Nombre de quien recibirá el pedido\nleonide"
    // No capturar la siguiente etiqueta (📲 Número de celular) si el nombre viene vacío.
    new RegExp(
      `${_RE_EMOJI_NOMBRE}\\s*(?:Nombre[^\\n]*)?\\n+\\s*(?!📲|💰|📍|Horario|Producto|N[uú]mero)([^\\n]+)`,
      'iu'
    ),
    new RegExp(`Nombre[^:\\n]*:\\s*([\\s\\S]*?)${finNombre}`, 'iu'),
    /(?:Recibe|A\s+nombre\s+de|Contacto)\s*:\s*([^\n]+)/i,
  ];
  for (const re of nomPatrones) {
    const m = b.match(re);
    if (m && m[1]) {
      nombre = limpiarNombreExtraidoPedido(m[1]);
      if (nombre) break;
    }
  }

  let telefono = '';
  let telefonos = [];
  const telPatrones = [
    new RegExp(
      `📲[^:\\n]*:\\s*([\\s\\S]*?)(?=💰|Producto|Pedido|Horario|¿Todo|Para agilizar|Env[ií]o|https?:|$)`,
      'u'
    ),
    // Sin dos puntos: "📲 Número de celular\n3018284151"
    new RegExp(
      `📲\\s*(?:N[uú]mero\\s+de\\s+celular|Celular|Tel[ée]fono|WhatsApp|M[oó]vil)?\\s*\\n+\\s*([^\\n]{7,})`,
      'iu'
    ),
    new RegExp(
      `📲\\s*(?:N[uú]mero\\s+de\\s+celular|Celular|Tel[ée]fono)?\\s+([^\\n]{7,})`,
      'iu'
    ),
    /(?:Tel[ée]fono|N[uú]mero\s+de\s+celular|Celular|WhatsApp|M[oó]vil)[^:\n]*:\s*([^\n]+)/i,
    /(?:N[uú]mero\s+de\s+celular|Celular|Tel[ée]fono)\b\s*\n+\s*([^\n]{7,})/i,
  ];
  for (const re of telPatrones) {
    const m = b.match(re);
    if (m && m[1]) {
      const crudos = digitosTelefonoEncontrados(m[1]);
      telefonos = uniquificarTelefonosLista(crudos);
      telefono = telefonos[0] || crudos[0] || '';
      if (telefono) break;
      telefono = '';
      telefonos = [];
    }
  }

  let valor = '0';
  const valorLineas = extraerValorAPagarDesdeBloque(b);
  if (valorLineas) {
    valor = valorLineas;
  } else {
    const finValor =
      `(?=Env[ií]o|Horario|Producto|¿Todo|Para agilizar|📍|${_RE_EMOJI_NOMBRE}|📲|💰|https?:|\\n\\s*\\d+:\\s*\\n?\\s*Para|$)`;
  const valPatrones = [
    new RegExp(
        `(?:Valor\\s+a\\s+pagar|Valor\\s+a\\s+recoger)[^:\\n]*:\\s*([\\s\\S]*?)${finValor}`,
      'i'
    ),
      new RegExp(`💰(?!\\s*Env[ií]o\\b)[^:\\n]*:\\s*([\\s\\S]*?)${finValor}`, 'iu'),
  ];
  for (const re of valPatrones) {
    const m = b.match(re);
    if (m && m[1]) {
      const raw = m[1].trim().split('\n')[0].trim();
        if (/env[ií]o|pagados|gracias/i.test(raw)) continue;
      const soloDigitos = raw.replace(/[^\d]/g, '');
      if (soloDigitos) {
        valor = soloDigitos;
        break;
      }
    }
  }
  if (!valor || valor === '0') {
    const respaldo = extraerMontoValorRespaldoSinEnvio(b);
    if (respaldo != null) valor = respaldo;
  }
  }

  // Solo productos entre "Producto" y "¿Todo en orden?"
  const productos = extraerProductosSoloDelBloque(b);

  return { direccion, nombre, telefono, telefonos, valor, productos };
}

function fetchConTimeout(url, opciones, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...opciones, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function resolverUrlCorta(url) {
  const proxies = [
    `https://corsproxy.io/?${encodeURIComponent(url)}`,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
    `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
  ];
  for (const proxyUrl of proxies) {
    try {
      const resp = await fetchConTimeout(proxyUrl, {}, 12000);
      const html = await resp.text();
      const coords = extraerCoordenadas(html);
      if (coords) return coords;
      const urlsEnHtml = html.match(/https?:\/\/(?:(?:www\.)?google\.[a-z.]+\/maps|maps\.apple\.com)[^\s"'<>]+/g) || [];
      for (const u of urlsEnHtml) {
        let decoded;
        try { decoded = decodeURIComponent(u); } catch (e) { decoded = u; }
        const c = extraerCoordenadas(decoded);
        if (c) return c;
      }
      const llMatch = html.match(/"latitude"\s*:\s*(-?\d+(?:\.\d+)?).*?"longitude"\s*:\s*(-?\d+(?:\.\d+)?)/s);
      if (llMatch) {
        const lat = parseFloat(llMatch[1]), lng = parseFloat(llMatch[2]);
        if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) return { lat, lng };
      }
      const centerMatch = html.match(/center=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
      if (centerMatch) {
        const lat = parseFloat(centerMatch[1]), lng = parseFloat(centerMatch[2]);
        if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) return { lat, lng };
      }
    } catch (e) { continue; }
  }
  return null;
}

async function geocodificarParaCoordenadas(direccion) {
  const limpia = direccion.replace(/#/g, ' ').replace(/\s+/g, ' ').trim();
  const consultas = [
    limpia + ', Bogotá, Colombia',
    limpia + ', Bogotá',
    limpia,
  ];
  for (const q of consultas) {
    try {
      const resp = await fetchConTimeout(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=1&countrycodes=co`,
        { headers: { 'User-Agent': 'DeliveryApp/1.0' } },
        10000
      );
      const data = await resp.json();
      if (data && data.length > 0) {
        return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
      }
    } catch (e) { continue; }
  }
  return null;
}

function estaEnZonaOperacion(coords) {
  if (!coords) return false;
  // Bogota y alrededores operativos
  return coords.lat >= 4.1 && coords.lat <= 5.2 && coords.lng >= -74.7 && coords.lng <= -73.5;
}

function mensajePedidoFueraLimites(pedidoId) {
  const n = pedidoId != null && pedidoId !== '' ? ` #${pedidoId}` : '';
  return `El pedido${n} no se puede cargar porque se encuentra fuera de los límites de entrega.`;
}

async function completarCoordenadasPedido(pedido, mapUrl, direccion) {
  if (!pedido || !mapUrl) return;
  const clave = clavePedido(pedido);
  let coords = null;
  try {
    coords = await obtenerCoordenadas(mapUrl, direccion);
  } catch (e) {
    console.error(e);
  }
  const actual = pedidos.find((p) => clavePedido(p) === clave) || pedido;
  if (!actual) return;
  if (coords && coords.fueraDeZona) {
    mostrarToast(mensajePedidoFueraLimites(actual.id), 'warning', 12000);
    const validas = actual.coords && estaEnZonaOperacion(actual.coords);
    if (!validas) quitarPedidoDeLaLista(actual);
    return;
  }
  if (!coords) {
    mostrarToast(
      `Pedido #${actual.id} quedó en la lista sin coordenadas. Abre el enlace, copia el enlace completo y pégalo abajo para aplicar.`,
      'warning',
      12000
    );
    return;
  }
  actual.coords = { lat: coords.lat, lng: coords.lng };
  actual.mapUrl = `https://www.google.com/maps?q=${coords.lat},${coords.lng}`;
  guardarPedidos();
  if (idTiendaPedido(actual) === String(tiendaActivaId || TIENDA_DEFAULT_ID)) {
    renderPedidos();
    actualizarMarcadores({ conservarVista: false });
  }
}

async function obtenerCoordenadas(url, direccion) {
  const coords = extraerCoordenadas(url);
  if (coords) {
    if (!estaEnZonaOperacion(coords)) return { fueraDeZona: true };
    return coords;
  }
  if (/goo\.gl|maps\.app|maps\.apple/i.test(url)) {
    const resuelto = await resolverUrlCorta(url);
    if (resuelto) {
      if (!estaEnZonaOperacion(resuelto)) return { fueraDeZona: true };
      return resuelto;
    }
  }
  if (direccion) {
    const geocod = await geocodificarParaCoordenadas(direccion);
    if (geocod && estaEnZonaOperacion(geocod)) return geocod;
  }
  return null;
}

async function procesarPedido() {
  if (sesionUsuario && !esSesionAdmin()) {
    mostrarToast('Solo un administrador puede registrar pedidos desde aquí.', 'warning');
    return;
  }
  const texto = document.getElementById("textoPedido").value.trim();
  if (!texto) {
    mostrarToast('Por favor, pega el formato del pedido', 'warning');
    return;
  }

  if ((texto.match(/Para agilizar tu pedido/g) || []).length > 1) {
    await procesarMultiplesPedidos(texto);
    return;
  }

  await mostrarLoadingYEsperarPintado();
  try {
  const textoLimpio = limpiarTimestampsChat(texto);

  const numeroMatch = textoLimpio.match(/(\d+):\s*\n?\s*Para\s+agilizar/i) || textoLimpio.match(/^(\d+):/m);
  const numeroPedido = numeroMatch ? parseInt(numeroMatch[1]) : null;

  const campos = extraerCamposPedido(textoLimpio);

  const urlsEnPegado = extraerTodasLasUrlsMapsEnTexto(textoLimpio);
  const mapUrl = urlsEnPegado.length > 0
    ? elegirUrlMapsParaBloque(textoLimpio, textoLimpio, 0, urlsEnPegado)
    : '';
  const coordsInmediatas = mapUrl ? extraerCoordenadas(mapUrl) : null;
  if (coordsInmediatas && !estaEnZonaOperacion(coordsInmediatas)) {
    mostrarToast(mensajePedidoFueraLimites(numeroPedido), 'warning', 12000);
    return;
  }

  const tidActiva = String(tiendaActivaId || TIENDA_DEFAULT_ID);
  const idxExistente =
    numeroPedido != null
      ? pedidos.findIndex(
          (p) => Number(p.id) === Number(numeroPedido) && idTiendaPedido(p) === tidActiva
        )
      : -1;
  const pedidoId = idxExistente >= 0 ? Number(numeroPedido) : generarPedidoId(numeroPedido);
  const mapUrlFinal = mapUrl;

  const productosLimpios = Array.isArray(campos.productos) ? campos.productos : [];
  const valorLimpio = String(campos.valor || '0').replace(/[^\d]/g, '') || '0';

  let pedidoFinalId = pedidoId;
  if (idxExistente >= 0) {
    const prev = pedidos[idxExistente];
    prev.nombre = campos.nombre;
    prev.telefono = campos.telefono;
    prev.telefonos = Array.isArray(campos.telefonos) ? campos.telefonos : [];
    prev.direccion = campos.direccion;
    prev.productos = productosLimpios;
    prev.valor = valorLimpio;
    prev.valorOriginal = null;
    prev.valorModificado = false;
    prev.textoOriginal = texto;
    if (mapUrlFinal) {
      prev.mapUrl = mapUrlFinal;
      prev.coords = null;
    }
    sincronizarAvisoTelefonoPedido(prev);
    pedidoFinalId = prev.id;
  } else {
  const baseNuevo = pedidoNuevoBase();
  if (sesionUsuario) baseNuevo.createdBy = String(sesionUsuario.id);
    const nuevoPedido = {
    id: pedidoId,
    nombre: campos.nombre,
    telefono: campos.telefono,
    telefonos: Array.isArray(campos.telefonos) ? campos.telefonos : [],
    direccion: campos.direccion,
      productos: productosLimpios,
      valor: valorLimpio,
      valorOriginal: null,
      valorModificado: false,
    textoOriginal: texto,
    mapUrl: mapUrlFinal,
    coords: null,
    ...baseNuevo
    };
    sincronizarAvisoTelefonoPedido(nuevoPedido);
    nuevoPedido.pendienteServidor = true;
    recordarPedidoCreadoEnSesion(nuevoPedido);
    pedidos.push(nuevoPedido);
    pedidoFinalId = nuevoPedido.id;
  }

  guardarPedidos();
  vistaPedidosSeleccionadaManual = true;
  vistaPedidosActual = 'pendientes';
  renderPedidos();
  if (!mapa) void initMap();
  else actualizarMarcadores({ conservarVista: false });
  void forzarSyncPedidosAhora().catch((e) => console.error(e));
  const pedidoParaCoords = pedidos[indicePedidoEnTienda(pedidoFinalId, tidActiva)];
  if (mapUrl) void completarCoordenadasPedido(pedidoParaCoords, mapUrl, campos.direccion);
  const pedidoAviso = pedidoVistaPorId(pedidoFinalId);
  if (pedidoAviso && pedidoAviso.avisoTelefono) scrollToTopApp();

  setTimeout(() => actualizarMarcadores(), 500);

  document.getElementById("textoPedido").value = "";
  const prodTxt = productosLimpios.length ? productosLimpios.join(' · ') : '(sin producto)';
  const valorTxt = Number(valorLimpio || 0).toLocaleString('es-CO');
  const extraNumero =
    idxExistente < 0 && numeroPedido != null && Number(pedidoFinalId) !== Number(numeroPedido)
      ? ` El #${numeroPedido} ya existía en otra tienda; se guardó como #${pedidoFinalId}.`
      : '';
  const avisoSinMapa = mapUrl
    ? ''
    : ' No se mostrará en el mapa porque no tiene el enlace para ubicarlo.';
  mostrarToast(
    `Pedido #${pedidoFinalId} ${idxExistente >= 0 ? 'actualizado' : 'agregado'}. Productos: ${prodTxt}. Valor: $${valorTxt}.${extraNumero}${avisoSinMapa}`,
    mapUrl ? 'success' : 'warning',
    mapUrl ? (extraNumero ? 12000 : 9000) : 12000
  );
  } finally {
    setAppLoadingVisible(false);
  }
}

async function procesarMultiplesPedidos(texto) {
  if (sesionUsuario && !esSesionAdmin()) {
    mostrarToast('Solo un administrador puede registrar pedidos desde aquí.', 'warning');
    return;
  }
  await mostrarLoadingYEsperarPintado();
  try {
  const textoLimpio = limpiarTimestampsChat(texto);
  // Algunos chats no incluyen “¿Todo en orden?” o cambia el texto, así que partimos por cada “Para agilizar…”.
  const bloques = (() => {
    const s = String(textoLimpio || '');
    // Sin flag /m: el $ del lookahead es solo fin de cadena. Con /m, $ coincide al final de cada línea y
    // el bloque se corta en la primera línea que termina en “…datos:”, dejando 📍/🙋 fuera del match.
    const re = /(^|\n)\s*(\d+):\s*\n?\s*Para\s+agilizar[\s\S]*?(?=\n\s*\d+:\s*\n?\s*Para\s+agilizar|$)/gi;
    const encontrados = [];
    let m;
    while ((m = re.exec(s))) {
      const bloque = (m[0] || '').replace(/^\n/, '').trim();
      if (bloque) encontrados.push(bloque);
    }
    if (encontrados.length > 0) return encontrados;
    const legacy = s.split(/¿Todo en orden\?\s*😊?\s*/).map((b) => b.trim()).filter(Boolean);
    return legacy;
  })();
  const urlsGlobal = extraerTodasLasUrlsMapsEnTexto(textoLimpio);

  // Mapa de URLs por número de pedido, según el orden en el chat.
  // En el formato de WhatsApp suele aparecer:
  //   N:
  //   <url maps>
  //   N:
  //   Para agilizar...
  // Pero a veces llega como:
  //   <url maps>
  //   N:
  //   Para agilizar...
  // Si solo usamos urlsGlobal por índice, se puede desalinear y repetir ubicaciones.
  const urlsPorNumero = (() => {
    const map = new Map();
    let numActual = null;
    const lineas = String(textoLimpio || '').split('\n');
    const pushUrl = (n, u) => {
      if (n == null) return;
      const nn = Number(n);
      if (!Number.isFinite(nn)) return;
      if (!map.has(nn)) map.set(nn, []);
      map.get(nn).push(String(u || '').trim());
    };

    for (let i = 0; i < lineas.length; i++) {
      const line = String(lineas[i] || '').trim();
      const mNum = line.match(/^(\d+):\s*$/);
      if (mNum) {
        numActual = Number(mNum[1]);
        continue;
      }

      const mUrl = line.match(patronUrlMapsRegexUna());
      if (!mUrl) continue;

      const u = mUrl[0].trim();

      // Caso normal: "N:" antes de la URL.
      if (numActual != null) {
        pushUrl(numActual, u);
        continue;
      }

      // Caso común en chats: la URL llega justo antes del "N:".
      // Buscamos el próximo "N:" cercano, deteniéndonos si aparece otro URL o "Para agilizar".
      let numCercano = null;
      for (let j = i + 1; j < Math.min(i + 8, lineas.length); j++) {
        const t = String(lineas[j] || '').trim();
        if (!t) continue;
        const mNum2 = t.match(/^(\d+):\s*$/);
        if (mNum2) { numCercano = Number(mNum2[1]); break; }
        if (patronUrlMapsRegexUna().test(t)) break;
        if (/Para\s+agilizar/i.test(t)) break;
      }
      if (numCercano != null) pushUrl(numCercano, u);
    }
    return map;
  })();

  let agregados = 0;
  let errores = [];
  const pendientesCoords = [];
  const sinEnlaceMapa = [];

  const btnProcesar = document.querySelector('.btn-primary');
  const textoOriginalBtn = btnProcesar ? btnProcesar.textContent : '';

  let indicePedidoEnLote = 0;
  for (const bloque of bloques) {
    // Antes se exigía 📍; algunos formatos lo omiten o lo cambian.
    if (!/Para\s+agilizar/i.test(bloque)) continue;

    const numMatch = bloque.match(/(\d+):\s*\n?\s*Para\s+agilizar/i) || bloque.match(/(\d+):\s*\n/);
    const numLabel = numMatch ? '#' + numMatch[1] : '?';
    const numeroPedido = numMatch ? parseInt(numMatch[1]) : null;

    // 1) Primero, usa URL asociada al número (si existe).
    let mapUrl = '';
    if (numeroPedido != null && urlsPorNumero.has(numeroPedido) && urlsPorNumero.get(numeroPedido).length > 0) {
      mapUrl = urlsPorNumero.get(numeroPedido).shift();
    }
    // 2) Si no hay, intenta heurística por bloque / índice.
    if (!mapUrl) mapUrl = elegirUrlMapsParaBloque(textoLimpio, bloque, indicePedidoEnLote, urlsGlobal);
    indicePedidoEnLote += 1;
    const coordsInmediatas = mapUrl ? extraerCoordenadas(mapUrl) : null;
    if (coordsInmediatas && !estaEnZonaOperacion(coordsInmediatas)) {
      errores.push(mensajePedidoFueraLimites(numeroPedido != null ? numeroPedido : numLabel));
      continue;
    }

    const campos = extraerCamposPedido(bloque);

    const pedidoId = generarPedidoId(numeroPedido);
    const mapUrlFinal = mapUrl;

    const baseLote = pedidoNuevoBase();
    if (sesionUsuario) baseLote.createdBy = String(sesionUsuario.id);
    const nuevoPedido = {
      id: pedidoId,
      nombre: campos.nombre,
      telefono: campos.telefono,
      telefonos: Array.isArray(campos.telefonos) ? campos.telefonos : [],
      direccion: campos.direccion,
      productos: Array.isArray(campos.productos) ? campos.productos : [],
      valor: campos.valor || '0',
      valorOriginal: null,
      valorModificado: false,
      textoOriginal: bloque.trim(),
      mapUrl: mapUrlFinal,
      coords: null,
      ...baseLote
    };
    sincronizarAvisoTelefonoPedido(nuevoPedido);
    nuevoPedido.pendienteServidor = true;
    recordarPedidoCreadoEnSesion(nuevoPedido);
    pedidos.push(nuevoPedido);
    if (mapUrl) pendientesCoords.push({ pedido: nuevoPedido, mapUrl, direccion: campos.direccion });
    else sinEnlaceMapa.push(nuevoPedido.id);

    agregados++;
  }

  if (btnProcesar) { btnProcesar.textContent = textoOriginalBtn; btnProcesar.disabled = false; }

  if (agregados > 0) {
    guardarPedidos();
    vistaPedidosSeleccionadaManual = true;
    vistaPedidosActual = 'pendientes';
    renderPedidos();
    if (!mapa) void initMap();
    else actualizarMarcadores({ conservarVista: false });
    void forzarSyncPedidosAhora().catch((e) => console.error(e));
    for (const item of pendientesCoords) {
      void completarCoordenadasPedido(item.pedido, item.mapUrl, item.direccion);
    }
    if (pedidos.some((p) => p && p.avisoTelefono)) scrollToTopApp();
    setTimeout(() => actualizarMarcadores(), 500);
    document.getElementById("textoPedido").value = "";
  }

  let msg = `Se agregaron ${agregados} pedido(s)`;
  if (sinEnlaceMapa.length > 0) {
    msg += `\n\nPedido${sinEnlaceMapa.length > 1 ? 's' : ''} #${sinEnlaceMapa.join(', #')}: no se mostrar${sinEnlaceMapa.length > 1 ? 'án' : 'á'} en el mapa porque no tiene${sinEnlaceMapa.length > 1 ? 'n' : ''} el enlace para ubicarlo${sinEnlaceMapa.length > 1 ? 's' : ''}.`;
  }
  if (errores.length > 0) {
    msg += `\n\n${errores.length} pedido(s) no agregado(s):\n${errores.join('\n')}`;
  }
  mostrarToast(msg, errores.length > 0 || sinEnlaceMapa.length > 0 ? 'warning' : 'success', errores.length > 0 || sinEnlaceMapa.length > 0 ? 12000 : 6000);
  } finally {
    setAppLoadingVisible(false);
  }
}

let edicionPedidosEnEstaSesion = false;
const pedidosCreadosEnSesion = new Set();
const pedidosEliminadosEnSesion = new Set();
let pedidosEliminadosCargados = false;

function recordarPedidoCreadoEnSesion(pedido) {
  const k = clavePedido(pedido);
  if (k) pedidosCreadosEnSesion.add(k);
}

function claveBorradosPedidos() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryPedidosBorrados_v1_${uid}`;
}

function asegurarPedidosEliminadosCargados() {
  if (pedidosEliminadosCargados) return;
  pedidosEliminadosCargados = true;
  try {
    const rawSesion = sessionStorage.getItem(claveBorradosPedidos());
    const rawServidor = localStorage.getItem(getPedidosBorradosServidorKey());
    const arr = []
      .concat(rawSesion ? JSON.parse(rawSesion) : [])
      .concat(rawServidor ? JSON.parse(rawServidor) : []);
    if (Array.isArray(arr)) arr.forEach((id) => pedidosEliminadosEnSesion.add(String(id)));
  } catch (_e) {}
}

function recordarPedidoEliminado(pedido) {
  const sid = Number(pedido && pedido.storageId);
  const id = Number.isFinite(sid) && sid > 0 ? sid : idAlmacenPedido(pedido);
  if (id) pedidosEliminadosEnSesion.add(String(id));
  const k = clavePedido(pedido);
  if (k) pedidosCreadosEnSesion.delete(k);
  try {
    sessionStorage.setItem(claveBorradosPedidos(), JSON.stringify([...pedidosEliminadosEnSesion]));
    localStorage.setItem(getPedidosBorradosServidorKey(), JSON.stringify([...pedidosEliminadosEnSesion]));
  } catch (_e) {}
}

function pedidoEstaEliminado(pedido) {
  asegurarPedidosEliminadosCargados();
  const clave = clavePedido(pedido);
  if (clave && pedidosCreadosEnSesion.has(clave)) return false;
  const sid = Number(pedido && pedido.storageId);
  if (Number.isFinite(sid) && sid > 0 && pedidosEliminadosEnSesion.has(String(sid))) return true;
  return false;
}

function filtrarPedidosEliminados(lista) {
  return (Array.isArray(lista) ? lista : []).filter((p) => !pedidoEstaEliminado(p));
}

function mezclarPedidosCreadosEnSesion(lista) {
  const base = Array.isArray(lista) ? lista.slice() : [];
  if (!pedidosCreadosEnSesion.size) return base;
  for (const p of pedidos) {
    const k = clavePedido(p);
    if (!k || !pedidosCreadosEnSesion.has(k) || pedidoEstaEliminado(p)) continue;
    const idx = base.findIndex((x) => clavePedido(x) === k);
    if (idx >= 0) {
      const remoto = base[idx];
      const local = { ...p };
      const sid = Number(remoto && remoto.storageId);
      if (Number.isFinite(sid) && sid > 0) local.storageId = sid;
      base[idx] = local;
    } else base.push(p);
  }
  return base;
}

function claveEdicionLocalPedidos() {
  const uid = sesionUsuario?.id || getAuthActiveUserId() || '0';
  return `deliveryPedidosEditadosEn_v1_${uid}`;
}

function marcarEdicionLocalPedidos() {
  edicionPedidosEnEstaSesion = true;
  const ahora = Date.now();
  try {
    localStorage.setItem(claveEdicionLocalPedidos(), String(ahora));
  } catch (_e) {}
  return ahora;
}

function leerEdicionLocalPedidos() {
  try {
    return Number(localStorage.getItem(claveEdicionLocalPedidos()) || '0') || 0;
  } catch (_e) {
    return 0;
  }
}

function firmaEstadoPedido(pedido) {
  if (!pedido) return '';
  return [
    pedido.entregado ? 1 : 0,
    pedido.enCurso ? 1 : 0,
    pedido.cancelado ? 1 : 0,
    pedido.llegoDestino ? 1 : 0,
    pedido.notificadoEnCamino ? 1 : 0,
  ].join('');
}

let firmaEstadoPedidosPrevia = new Map();

function sellarEstadoSiCambio() {
  const siguiente = new Map();
  for (const pedido of pedidos) {
    const clave = clavePedido(pedido);
    if (!clave) continue;
    const firma = firmaEstadoPedido(pedido);
    const previa = firmaEstadoPedidosPrevia.get(clave);
    if (previa !== undefined && previa !== firma) pedido.estadoMs = Date.now();
    siguiente.set(clave, firma);
  }
  firmaEstadoPedidosPrevia = siguiente;
}

function guardarPedidos() {
  sellarEstadoSiCambio();
  pedidosGeneracion += 1;
  pedidos = deduplicarPedidosPorId(pedidos);
  guardarCachePedidos();
  if (!sesionUsuario) return;
  marcarEdicionLocalPedidos();
  bumpPedidosLocalRev();
  marcarPedidosSyncPendiente(true);
  if (syncPedidosEnCurso) {
    syncPedidosRepetir = true;
    return;
  }
  programarSyncPedidosRemoto();
}

function actualizarPestañasListaPedidos(pendientes, enCurso, entregados, cancelados) {
  const tabs = document.querySelectorAll('#pedidosTabs [data-vista-pedidos]');
  const cfg = {
    pendientes: { icon: 'clock', texto: 'Pendientes' },
    enCurso: { icon: 'truck', texto: 'En ruta' },
    entregados: { icon: 'circle-check', texto: 'Finalizados' },
    cancelados: { icon: 'ban', texto: 'Cancelados' }
  };
  tabs.forEach((btn) => {
    const vista = btn.getAttribute('data-vista-pedidos');
    if (!vista || !cfg[vista]) return;
    let n = 0;
    if (vista === 'pendientes') n = pendientes.length;
    else if (vista === 'enCurso') n = enCurso.length;
    else if (vista === 'entregados') n = entregados.length;
    else if (vista === 'cancelados') n = cancelados.length;
    const { icon, texto } = cfg[vista];
    btn.innerHTML = `${uiIcon(icon)} ${texto} (${n})`;
    btn.hidden = vista !== 'pendientes' && n === 0;
    btn.classList.toggle('active', vista === vistaPedidosActual);
    btn.setAttribute('aria-selected', vista === vistaPedidosActual ? 'true' : 'false');
  });
}

function uidPedidoAsignado(p) {
  const v = p.assignedTo;
  if (v == null || v === '') return '';
  return String(v).trim();
}

function obtenerValorAReclamarPedido(pedido) {
  const metodo = pedido && pedido.metodoPagoEntrega ? String(pedido.metodoPagoEntrega) : '';
  if (metodo === 'pagado_tienda' || metodo === 'es_cambio' || metodo === 'devolucion') return 0;
  if (pedido && pedido.esDevolucionCliente) return 0;
  const n = parseInt((pedido && pedido.valor) || 0, 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Si el cliente pagó (en parte) en efectivo y las vueltas se dieron por Nequi/Daviplata,
 * ese monto de cambio se queda en efectivo físico y sale del medio digital.
 * Ej: cobran $75.000, billete $100.000, vueltas $25.000 por Nequi
 * → efectivo $100.000, Nequi -$25.000 (neto a tienda sigue $75.000).
 */
function aplicarAjusteVueltasDigitalesSobreMontos(datosPago) {
  const out = {
    metodo: datosPago.metodo,
    montoNequi: Number(datosPago.montoNequi || 0),
    montoDaviplata: Number(datosPago.montoDaviplata || 0),
    montoEfectivo: Number(datosPago.montoEfectivo || 0),
    dioCambio: !!datosPago.dioCambio,
    cambioMetodo: String(datosPago.cambioMetodo || ''),
    montoCambio: Number(datosPago.montoCambio || 0),
  };
  if (!out.dioCambio || out.montoCambio <= 0) return out;
  const medio = out.cambioMetodo;
  if (medio !== 'nequi' && medio !== 'daviplata') return out;

  const pagoIncluyeEfectivo =
    out.montoEfectivo > 0 ||
    out.metodo === 'efectivo' ||
    out.metodo === 'nequi_efectivo' ||
    out.metodo === 'daviplata_efectivo';
  if (!pagoIncluyeEfectivo) return out;

  out.montoEfectivo += out.montoCambio;
  if (medio === 'nequi') out.montoNequi -= out.montoCambio;
  else out.montoDaviplata -= out.montoCambio;
  out.ajusteVueltasDigitales = true;
  return out;
}

function formatearMontoConSigno(n) {
  const v = Number(n || 0);
  if (v < 0) return `-$${Math.abs(v).toLocaleString('es-CO')}`;
  return `$${v.toLocaleString('es-CO')}`;
}

/** Tarifa fija por envío entregado o no entregado con recogida en punto. */
const TARIFA_PAGO_MENSAJERO = 12000;

/** Mismos filtros y sumas que el resumen del mensajero (Nequi, Daviplata, domicilio, etc.). */
function calcularTotalesEntregaPedidos(arr) {
  const lista = Array.isArray(arr) ? arr : [];
  /** Pedidos aún no finalizados: lo que falta cobrar al cliente (sin domicilio). */
  const totalDelDia = lista
    .filter((p) => !p.cancelado && !p.entregado)
    .reduce((sum, p) => sum + obtenerValorAReclamarPedido(p), 0);
  /** Suma de valores de pedidos entregados; pagado en tienda / cambio aportan 0. */
  const recogidoDelDia = lista
    .filter((p) => p.entregado && !p.noEntregado)
    .reduce((sum, p) => sum + obtenerValorAReclamarPedido(p), 0);
  const enviosEntregados = lista.filter((p) => p.entregado && !p.noEntregado).length;
  const enviosNoEntregadosEnPunto = lista.filter((p) => p.noEntregado && p.envioRecogido).length;
  const pagoDomiciliario = (enviosEntregados + enviosNoEntregadosEnPunto) * TARIFA_PAGO_MENSAJERO;
  const entregarTienda = Math.max(recogidoDelDia - pagoDomiciliario, 0);
  const totalPagadoNequi = lista
    .filter((p) => p.entregado && !p.noEntregado)
    .reduce((sum, p) => sum + Number(p.montoNequi || 0), 0);
  const totalPagadoDaviplata = lista
    .filter((p) => p.entregado && !p.noEntregado)
    .reduce((sum, p) => sum + Number(p.montoDaviplata || 0), 0);
  const totalPagadoEfectivo = lista
    .filter((p) => p.entregado && !p.noEntregado)
    .reduce((sum, p) => sum + Number(p.montoEfectivo || 0), 0);
  const hayDatos =
    totalDelDia > 0 ||
    recogidoDelDia > 0 ||
    pagoDomiciliario > 0 ||
    entregarTienda > 0 ||
    totalPagadoNequi !== 0 ||
    totalPagadoDaviplata !== 0 ||
    totalPagadoEfectivo !== 0;
  return {
    totalDelDia,
    recogidoDelDia,
    pagoDomiciliario,
    entregarTienda,
    totalPagadoNequi,
    totalPagadoDaviplata,
    totalPagadoEfectivo,
    hayDatos,
  };
}

function pintarResumenDiaPorTienda() {
  const host = document.getElementById('totalesResumenPorTienda');
  const unico = document.getElementById('totalesResumen');
  if (!host) return;
  if (!esSesionMensajero()) {
    host.style.display = 'none';
    host.innerHTML = '';
    return;
  }
  if (unico) unico.style.display = 'none';
  const grupos = agruparItemsPedidoPorTienda(pedidosVistaOperacion());
  const bloques = [];
  for (const grupo of grupos) {
    const pedidosGrupo = grupo.items;
    const totales = calcularTotalesEntregaPedidos(pedidosGrupo);
    if (!totales.hayDatos) continue;
    const color = colorTienda(grupo.id);
    bloques.push(
      `<section class="resumen-tienda">` +
        `<h3 class="resumen-tienda-titulo" style="background:${escapeHtmlAttr(color)};color:${escapeHtmlAttr(colorTextoSobreTienda(color))}">${escapeHtmlTexto(grupo.nombre)}</h3>` +
        htmlBloqueTotalesResumen(totales) +
      `</section>`
    );
  }
  host.innerHTML = bloques.join('');
  host.style.display = bloques.length ? 'flex' : 'none';
}

function htmlBloqueTotalesResumen(totales, opts = {}) {
  const ocultarNequi = !!(opts && opts.ocultarNequi);
  const ocultarTotalDelDia = !!(opts && opts.ocultarTotalDelDia);
  const showNequi = !ocultarNequi && totales.totalPagadoNequi !== 0 ? 'inline-flex' : 'none';
  const showDav = totales.totalPagadoDaviplata !== 0 ? 'inline-flex' : 'none';
  const showEfectivo = totales.totalPagadoEfectivo !== 0 ? 'inline-flex' : 'none';
  const showPagoDomiciliario = totales.pagoDomiciliario > 0 ? 'inline-flex' : 'none';
  const fmt = (x) => Number(x).toLocaleString('es-CO');
  const fmtNeto = (x) => {
    const v = Number(x || 0);
    if (v < 0) return `-${Math.abs(v).toLocaleString('es-CO')}`;
    return fmt(v);
  };
  const etiquetaNequi =
    totales.totalPagadoNequi < 0 ? 'Cambio enviado por Nequi (neto)' : 'Recogido por Nequi';
  const etiquetaDav =
    totales.totalPagadoDaviplata < 0 ? 'Cambio enviado por Daviplata (neto)' : 'Recogido por Daviplata';
  const bloqueTotalDelDia = ocultarTotalDelDia
    ? ''
    : `<div class="total-item total-total-dia">` +
      `<span class="total-icon icon-total-dia">${uiIcon('banknote')}</span>` +
      `Pendiente por recoger: $${fmt(totales.totalDelDia)}` +
      `</div>`;
  const bloqueNequi = ocultarNequi
    ? ''
    : `<div class="total-item total-nequi" style="display:${showNequi}">` +
      `<span class="total-icon icon-nequi">${uiIcon('smartphone')}</span>` +
      `${etiquetaNequi}: $${fmtNeto(totales.totalPagadoNequi)}` +
      `</div>`;
  return (
    `<div class="totales-resumen">` +
    `<div class="total-item total-recogido-dia">` +
    `<span class="total-icon icon-recogido-dia">${uiIcon('banknote')}</span>` +
    `Total recogido en el día: $${fmt(totales.recogidoDelDia)}` +
    `</div>` +
    `<div class="total-item total-pago-domiciliario" style="display:${showPagoDomiciliario}">` +
    `<span class="total-icon icon-pago-domiciliario">${uiIcon('bike')}</span>` +
    `Pago a domiciliario: $${fmt(totales.pagoDomiciliario)}` +
    `</div>` +
    `<div class="total-item total-entregar-tienda">` +
    `<span class="total-icon icon-entregar-tienda">${uiIcon('store')}</span>` +
    `A entregar a tienda: $${fmt(totales.entregarTienda)}` +
    `</div>` +
    bloqueTotalDelDia +
    bloqueNequi +
    `<div class="total-item total-daviplata" style="display:${showDav}">` +
    `<span class="total-icon icon-daviplata">${uiIcon('wallet')}</span>` +
    `${etiquetaDav}: $${fmtNeto(totales.totalPagadoDaviplata)}` +
    `</div>` +
    `<div class="total-item total-efectivo" style="display:${showEfectivo}">` +
    `<span class="total-icon icon-efectivo">${uiIcon('banknote')}</span>` +
    `Recogido en efectivo: $${fmt(totales.totalPagadoEfectivo)}` +
    `</div>` +
    `</div>`
  );
}

/** Contenedor legacy: los totales van dentro de cada tarjeta en `usuariosRolesAsignaciones`. */
function renderTotalesAdminPorMensajero() {
  const hostAdmin = document.getElementById('totalesAdminPorMensajero');
  if (!hostAdmin) return;
  hostAdmin.innerHTML = '';
  hostAdmin.style.display = 'none';
  hostAdmin.setAttribute('hidden', '');
  hostAdmin.setAttribute('aria-hidden', 'true');
  if (!esSesionAdmin()) return;
}

function pedidoTieneCoordsValidas(p) {
  return !!(
    p &&
    p.coords &&
    Number.isFinite(Number(p.coords.lat)) &&
    Number.isFinite(Number(p.coords.lng)) &&
    Number(p.coords.lat) >= -90 &&
    Number(p.coords.lat) <= 90 &&
    Number(p.coords.lng) >= -180 &&
    Number(p.coords.lng) <= 180
  );
}

function pedidoNecesitaCorregirLinkMaps(p) {
  if (!p || p.cancelado) return false;
  const url = String(p.mapUrl || '').trim();
  if (!url) return false;
  if (pedidoTieneCoordsValidas(p)) return false;
  const ext = extraerCoordenadas(url);
  return !ext;
}

function renderPanelLinksMapsPendientes() {
  const panel = document.getElementById('mapLinksPendientesPanel');
  const host = document.getElementById('mapLinksPendientesLista');
  if (!panel || !host) return;

  const pendientes = pedidosVistaOperacion().filter((p) => pedidoNecesitaCorregirLinkMaps(p));
  if (!pendientes.length) {
    panel.style.display = 'none';
    host.innerHTML = '';
    return;
  }

  const rows = pendientes
    .map((p) => {
      const id = Number(p.id);
      const url = String(p.mapUrl || '').trim();
      const safeUrl = escapeHtmlTexto(url);
      return (
        `<div class="map-links-item">` +
        `<div class="map-links-row-top">` +
        `<div class="map-links-pedido-label">Pedido #${escapeHtmlTexto(String(id))}</div>` +
        `<div class="map-links-url">${safeUrl}</div>` +
        `</div>` +
        `<div class="map-links-actions">` +
        `<button type="button" class="btn-map-open" onclick="abrirLinkMapsPendiente(${id})">Abrir</button>` +
        `</div>` +
        `<div class="map-links-input-wrap">` +
        `<input id="mapFixInput_${id}" class="map-links-input" type="text" placeholder="Pega aquí el enlace completo de Google Maps" value="">` +
        `<button type="button" class="btn-map-apply" onclick="void aplicarLinkMapsPendiente(${id})">Aplicar</button>` +
        `</div>` +
        `</div>`
      );
    })
    .join('');

  host.innerHTML = rows;
  panel.style.display = 'block';
}

function abrirLinkMapsPendiente(pedidoId) {
  const p = pedidoVistaPorId(pedidoId);
  if (!p) return;
  const url = String(p.mapUrl || '').trim();
  if (!url) return;
  window.open(url, '_blank');
}

async function aplicarLinkMapsPendiente(pedidoId) {
  const p = pedidoVistaPorId(pedidoId);
  if (!p) return;
  const input = document.getElementById(`mapFixInput_${Number(pedidoId)}`);
  const nuevaUrl = input ? String(input.value || '').trim() : '';
  if (!nuevaUrl) {
    mostrarToast('Pega un enlace completo de Google Maps para aplicar.', 'warning');
    return;
  }
  const coords = await obtenerCoordenadas(nuevaUrl, p.direccion);
    if (coords && coords.fueraDeZona) {
      mostrarToast(mensajePedidoFueraLimites(p.id), 'warning', 12000);
      return;
    }
    if (!coords) {
      const raw = extraerCoordenadas(nuevaUrl);
      if (raw && !estaEnZonaOperacion(raw)) {
        mostrarToast(mensajePedidoFueraLimites(p.id), 'warning', 12000);
      } else {
      mostrarToast(
        'No se pudieron obtener coordenadas en zona desde ese enlace (faltan en la URL o solo hay nombre de sitio). Abre Maps, elige “Compartir” y pega el enlace completo, o uno que muestre @latitud,longitud en la barra de direcciones.',
        'error',
        12000
      );
    }
    return;
  }
  p.coords = { lat: coords.lat, lng: coords.lng };
  p.mapUrl = `https://www.google.com/maps?q=${coords.lat},${coords.lng}`;
  guardarPedidos();
  renderPedidos();
  setTimeout(() => actualizarMarcadores(), 200);
  mostrarToast(`Ubicación aplicada al pedido #${p.id}`, 'success');
}

function renderPedidos() {
  // Si en memoria quedaron duplicados (por cache o recargas), normalizar antes de pintar.
  pedidos = deduplicarPedidosPorId(pedidos);
  const lista = document.getElementById("listaPedidos");
  const pendientes = [];
  const enCurso = [];
  const entregados = [];
  const cancelados = [];
  const visibles = new Set(pedidosVistaOperacion());
  pedidos.forEach((pedido, index) => {
    if (!visibles.has(pedido)) return;
    if (pedido.cancelado) cancelados.push({ pedido, index });
    else if (pedido.entregado) entregados.push({ pedido, index });
    else if (pedido.enCurso) enCurso.push({ pedido, index });
    else pendientes.push({ pedido, index });
  });

  if (!vistaPedidosSeleccionadaManual && !['entregados', 'cancelados'].includes(vistaPedidosActual)) {
    vistaPedidosActual = enCurso.length > 0 ? 'enCurso' : 'pendientes';
  }

  if (vistaPedidosActual === 'enCurso' && enCurso.length === 0) {
    vistaPedidosActual = 'pendientes';
  }
  if (vistaPedidosActual === 'entregados' && entregados.length === 0) {
    vistaPedidosActual = 'pendientes';
  }
  if (vistaPedidosActual === 'cancelados' && cancelados.length === 0) {
    vistaPedidosActual = 'pendientes';
  }

  if (pedidosVistaOperacion().length === 0) {
    vistaPedidosActual = 'pendientes';
    vistaPedidosSeleccionadaManual = false;
    const subVacio = esSesionMensajero()
      ? 'Aún no tienes pedidos asignados. Cuando un administrador te asigne entregas, aparecerán aquí separadas por tienda y podrás ordenar la ruta en el mapa.'
      : 'Pega un pedido desde WhatsApp en el cuadro de arriba.';
    lista.innerHTML = `<div class="empty-state" id="emptyState"><p>No hay pedidos aún</p><p class="text-sm">${escapeHtmlAttr(subVacio)}</p></div>`;
    actualizarPestañasListaPedidos([], [], [], []);
    const elResumenVacio = document.getElementById('totalesResumen');
    if (elResumenVacio) elResumenVacio.style.display = 'none';
    const elResumenTiendasVacio = document.getElementById('totalesResumenPorTienda');
    if (elResumenTiendasVacio) {
      elResumenTiendasVacio.style.display = 'none';
      elResumenTiendasVacio.innerHTML = '';
    }
    renderTotalesAdminPorMensajero();
    if (esSesionAdmin()) renderPanelAsignacionesMensajeros();
    renderPanelLinksMapsPendientes();
    renderListaOrdenEntrega();
    programarAjusteAltoMapa();
    programarActualizacionFabNavegacion();
    actualizarBannerAvisosTelefono();
    actualizarBannerPedidosCoincidentes();
    return;
  }

  actualizarPestañasListaPedidos(pendientes, enCurso, entregados, cancelados);

  lista.innerHTML = "";

  if (vistaPedidosActual === 'enCurso') {
    anexarSeccionesPedidos(lista, 'seccion-en-curso', enCurso, 'No hay pedidos en ruta');
  } else if (vistaPedidosActual === 'entregados') {
    anexarSeccionesPedidos(lista, 'seccion-entregados', entregados, 'No hay pedidos entregados');
  } else if (vistaPedidosActual === 'cancelados') {
    anexarSeccionesPedidos(lista, 'seccion-cancelados', cancelados, 'No hay pedidos cancelados');
  } else {
    anexarSeccionesPedidos(lista, 'seccion-pendientes', pendientes, 'No hay pedidos pendientes');
  }

  renderTotalesAdminPorMensajero();

  pintarResumenDiaPorTienda();
  const elResumen = document.getElementById('totalesResumen');
  const totales = calcularTotalesEntregaPedidos(pedidosVistaOperacion());
  if (elResumen && !esSesionMensajero()) {
    const elTotalDelDia = document.getElementById('totalDelDia');
    const elRecogidoDia = document.getElementById('totalRecogidoDia');
    const elPagoDomiciliario = document.getElementById('totalPagoDomiciliario');
    const elEntregarTienda = document.getElementById('totalEntregarTienda');
    const elPagadoNequi = document.getElementById('totalPagadoNequi');
    const elPagadoDaviplata = document.getElementById('totalPagadoDaviplata');
    const elPagadoEfectivo = document.getElementById('totalPagadoEfectivo');
    const itemNequi = elPagadoNequi ? elPagadoNequi.closest('.total-item') : null;
    const itemDaviplata = elPagadoDaviplata ? elPagadoDaviplata.closest('.total-item') : null;
    const itemEfectivo = elPagadoEfectivo ? elPagadoEfectivo.closest('.total-item') : null;
    const itemPagoDomiciliario = elPagoDomiciliario ? elPagoDomiciliario.closest('.total-item') : null;
    const itemEntregarTienda = elEntregarTienda ? elEntregarTienda.closest('.total-item') : null;
    const itemTotalDelDia = elTotalDelDia ? elTotalDelDia.closest('.total-item') : null;

    if (elTotalDelDia) elTotalDelDia.textContent = totales.totalDelDia.toLocaleString('es-CO');
    if (elRecogidoDia) elRecogidoDia.textContent = totales.recogidoDelDia.toLocaleString('es-CO');
    if (elPagoDomiciliario) elPagoDomiciliario.textContent = totales.pagoDomiciliario.toLocaleString('es-CO');
    if (elEntregarTienda) elEntregarTienda.textContent = totales.entregarTienda.toLocaleString('es-CO');
    if (elPagadoNequi) {
      elPagadoNequi.textContent =
        totales.totalPagadoNequi < 0
          ? `-${Math.abs(totales.totalPagadoNequi).toLocaleString('es-CO')}`
          : totales.totalPagadoNequi.toLocaleString('es-CO');
      if (itemNequi) {
        const label =
          totales.totalPagadoNequi < 0 ? 'Cambio enviado por Nequi (neto): $' : 'Recogido por Nequi: $';
        const icon = itemNequi.querySelector('.total-icon');
        itemNequi.innerHTML = '';
        if (icon) itemNequi.appendChild(icon);
        itemNequi.appendChild(document.createTextNode(` ${label}`));
        itemNequi.appendChild(elPagadoNequi);
      }
    }
    if (elPagadoDaviplata) {
      elPagadoDaviplata.textContent =
        totales.totalPagadoDaviplata < 0
          ? `-${Math.abs(totales.totalPagadoDaviplata).toLocaleString('es-CO')}`
          : totales.totalPagadoDaviplata.toLocaleString('es-CO');
      if (itemDaviplata) {
        const label =
          totales.totalPagadoDaviplata < 0
            ? 'Cambio enviado por Daviplata (neto): $'
            : 'Recogido por Daviplata: $';
        const icon = itemDaviplata.querySelector('.total-icon');
        itemDaviplata.innerHTML = '';
        if (icon) itemDaviplata.appendChild(icon);
        itemDaviplata.appendChild(document.createTextNode(` ${label}`));
        itemDaviplata.appendChild(elPagadoDaviplata);
      }
    }
    if (elPagadoEfectivo) elPagadoEfectivo.textContent = totales.totalPagadoEfectivo.toLocaleString('es-CO');
    if (itemNequi)
      itemNequi.style.display = totales.totalPagadoNequi !== 0 ? 'flex' : 'none';
    if (itemDaviplata)
      itemDaviplata.style.display = totales.totalPagadoDaviplata !== 0 ? 'flex' : 'none';
    if (itemEfectivo) itemEfectivo.style.display = totales.totalPagadoEfectivo !== 0 ? 'flex' : 'none';
    if (itemPagoDomiciliario)
      itemPagoDomiciliario.style.display = totales.pagoDomiciliario > 0 ? 'flex' : 'none';
    if (itemEntregarTienda)
      itemEntregarTienda.style.display =
        totales.recogidoDelDia > 0 || totales.pagoDomiciliario > 0 ? 'flex' : 'none';
    if (itemTotalDelDia)
      itemTotalDelDia.style.display = totales.totalDelDia > 0 ? 'flex' : 'none';
    elResumen.style.display = totales.hayDatos ? 'grid' : 'none';
  }

  renderPanelLinksMapsPendientes();
  renderListaOrdenEntrega();
  ajustarMapaConReintentos();
  programarAjusteAltoMapa();
  programarActualizacionFabNavegacion();
  actualizarBannerAvisosTelefono();
  actualizarBannerPedidosCoincidentes();
}

function cambiarVistaPedidos(vista) {
  if (!['pendientes', 'enCurso', 'entregados', 'cancelados'].includes(vista)) return;
  const vistaPed = pedidosVistaOperacion();
  let n = 0;
  if (vista === 'pendientes') {
    n = vistaPed.filter((p) => !p.cancelado && !p.entregado && !p.enCurso).length;
  } else if (vista === 'enCurso') {
    n = vistaPed.filter((p) => !p.cancelado && !p.entregado && p.enCurso).length;
  } else if (vista === 'entregados') {
    n = vistaPed.filter((p) => p.entregado).length;
  } else if (vista === 'cancelados') {
    n = vistaPed.filter((p) => p.cancelado).length;
  }
  if (vista !== 'pendientes' && n === 0) return;
  vistaPedidosSeleccionadaManual = true;
  vistaPedidosActual = vista;
  renderPedidos();
}

function htmlOpcionesMensajerosSelect(pedido) {
  const actual = String(pedido.assignedTo || '');
  let html = `<option value=""${actual === '' ? ' selected' : ''}>Sin asignar</option>`;
  for (const m of listaMensajerosCache) {
    const sel = actual === String(m.id) ? ' selected' : '';
    html += `<option value="${m.id}"${sel}>${escapeHtmlTexto(m.username)}</option>`;
  }
  return html;
}

function pintarSelectsMensajerosEnUI() {
    const bulk = document.getElementById('bulkAssignSelect');
    if (bulk) {
    const prev = bulk.value;
      bulk.innerHTML =
        '<option value="">Elegir mensajero…</option>' +
        listaMensajerosCache
          .map((m) => `<option value="${m.id}">${escapeHtmlTexto(m.username)}</option>`)
          .join('');
    if (prev && [...bulk.options].some((o) => o.value === prev)) bulk.value = prev;
  }
}

async function cargarMensajerosParaAsignacion() {
  if (!esSesionAdmin()) return;
  let ultimoError = null;
  for (let intento = 0; intento < 3; intento++) {
    try {
      const data = await apiJson('/api/users', { method: 'GET' });
      listaMensajerosCache = (data.users || []).filter((u) => u.role === 'mensajero');
      const habiaSelectsVacios = [...document.querySelectorAll('.pedido-asignacion-select')].some(
        (sel) => sel.options.length <= 1
      );
      pintarSelectsMensajerosEnUI();
      if (habiaSelectsVacios && listaMensajerosCache.length) renderPedidos();
      return;
  } catch (e) {
      ultimoError = e;
      await new Promise((r) => setTimeout(r, 400 * (intento + 1)));
  }
  }
  if (ultimoError) console.error(ultimoError);
}

async function asignarPedidoDesdeSelect(selectEl) {
  const pedidoId = Number(selectEl.getAttribute('data-asign-pedido-id'));
  if (!Number.isFinite(pedidoId)) return;
  const raw = String(selectEl.value || '').trim();
  const prev = selectEl.getAttribute('data-prev-value') || '';
  const userId = raw === '' ? null : Number(raw);
  if (raw !== '' && !Number.isFinite(userId)) return;
  const nombreMensajero = nombreMensajeroPorId(userId);
  const mensajeCarga =
    userId == null
      ? 'Quitando la asignación del pedido…'
      : nombreMensajero
        ? `Asignando el pedido al mensajero ${nombreMensajero}…`
        : 'Asignando el pedido al mensajero…';
  selectEl.disabled = true;
  await mostrarLoadingYEsperarPintado(mensajeCarga);
  try {
    await forzarSyncPedidosAhora();
    const pedidoLocal = pedidos.find((p) => idAlmacenPedido(p) === pedidoId) || pedidoVistaPorId(pedidoId);
    if (pedidoLocal) pedidoLocal.assignedTo = userId == null ? null : String(userId);
    const idAlmacen = pedidoLocal ? idAlmacenPedido(pedidoLocal) : pedidoId;
    await apiJson(`/api/orders/${idAlmacen}/assign`, {
      method: 'PATCH',
      body: JSON.stringify({
        userId,
        id: pedidoLocal ? Number(pedidoLocal.id) : pedidoId,
        tiendaId: pedidoLocal ? idTiendaPedido(pedidoLocal) : String(tiendaActivaId || ''),
        storageId: idAlmacen,
      }),
    });
    selectEl.setAttribute('data-prev-value', raw);
    await refrescarPedidosDesdeApi();
    renderPedidos();
    actualizarMarcadores();
    mostrarToast('Asignación guardada', 'success');
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
    selectEl.value = prev || '';
  } finally {
    setAppLoadingVisible(false);
    try {
      selectEl.disabled = false;
    } catch (_e) {}
  }
}

async function asignarActivosBulkDesdeBarra() {
  const sel = document.getElementById('bulkAssignSelect');
  if (!sel) return;
  const uid = Number(sel.value);
  if (!Number.isFinite(uid)) {
    mostrarToast('Elige un mensajero en la lista.', 'warning');
    return;
  }
  const nombreMensajero = nombreMensajeroPorId(uid);
  const mensajeCarga = nombreMensajero
    ? `Asignando los pedidos al mensajero ${nombreMensajero}…`
    : 'Asignando los pedidos al mensajero…';
  const bulkBtn = document.getElementById('bulkAssignBtn');
  sel.disabled = true;
  if (bulkBtn) bulkBtn.disabled = true;
  await mostrarLoadingYEsperarPintado(mensajeCarga);
  try {
    await forzarSyncPedidosAhora();
    const refsActivos = () =>
      pedidosDeTiendaActiva()
        .filter((p) => !p.entregado && !p.cancelado)
        .map((p) => ({
          id: Number(p.id),
          tiendaId: idTiendaPedido(p),
          storageId: idAlmacenPedido(p),
        }))
        .filter((ref) => ref.id > 0 || ref.storageId > 0);
    let orderIds = refsActivos();
  if (orderIds.length === 0) {
    mostrarToast('No hay pedidos activos para asignar.', 'info');
    return;
  }
    const marcarAsignadosLocal = () => {
      const clavesBulk = new Set(
        pedidosDeTiendaActiva()
          .filter((p) => !p.entregado && !p.cancelado)
          .map((p) => clavePedido(p))
          .filter(Boolean)
      );
      for (const p of pedidos) {
        if (clavesBulk.has(clavePedido(p))) p.assignedTo = String(uid);
      }
    };
    marcarAsignadosLocal();
    let respBulk = await apiJson('/api/orders/assign-bulk', {
      method: 'POST',
      body: JSON.stringify({ userId: uid, orderIds }),
    });
    if (Number(respBulk && respBulk.count) < orderIds.length) {
      await forzarSyncPedidosAhora();
      orderIds = refsActivos();
      marcarAsignadosLocal();
      respBulk = await apiJson('/api/orders/assign-bulk', {
        method: 'POST',
        body: JSON.stringify({ userId: uid, orderIds }),
      });
    }
    await refrescarPedidosDesdeApi();
    renderPedidos();
    actualizarMarcadores();
    const asignadosN = Number(respBulk && respBulk.count);
    const pedidosN = Number.isFinite(asignadosN) ? asignadosN : orderIds.length;
    mostrarToast(
      pedidosN < orderIds.length
        ? `Se asignaron ${pedidosN} de ${orderIds.length} pedidos. Vuelve a aplicar.`
        : `${pedidosN} pedido(s) asignado(s).`,
      pedidosN < orderIds.length ? 'warning' : 'success'
    );
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
  } finally {
    setAppLoadingVisible(false);
    sel.disabled = false;
    if (bulkBtn) bulkBtn.disabled = false;
  }
}

function aplicarVisibilidadPorRol() {
  const pegar = document.getElementById('sectionPegarPedido');
  if (pegar) {
    if (esSesionAdmin()) {
      pegar.style.display = '';
      pegar.removeAttribute('aria-hidden');
    } else {
      pegar.style.display = 'none';
      pegar.setAttribute('aria-hidden', 'true');
    }
  }
  const btnDel = document.getElementById('btnEliminarTodos');
  if (btnDel) btnDel.style.display = esSesionAdmin() ? '' : 'none';
  const bulk = document.getElementById('bulkAssignBar');
  if (bulk) bulk.style.display = esSesionAdmin() ? 'flex' : 'none';
  const btnMenuUsuarios = document.getElementById('btnMenuUsuarios');
  if (btnMenuUsuarios) btnMenuUsuarios.style.display = esSesionAdmin() ? '' : 'none';
  const btnMenuHistorial = document.getElementById('btnMenuHistorialEntregas');
  if (btnMenuHistorial) btnMenuHistorial.style.display = esSesionAdmin() || esSesionMensajero() ? '' : 'none';
  const btnMediosPagoMenu = document.getElementById('btnMediosPagoMenu');
  if (btnMediosPagoMenu) btnMediosPagoMenu.style.display = esSesionMensajero() ? '' : 'none';
  const btnCambiarTienda = document.getElementById('btnMenuCambiarTienda');
  if (btnCambiarTienda) btnCambiarTienda.style.display = esSesionAdmin() ? '' : 'none';
}

function anexarSeccionesPedidos(lista, claseExtra, items, textoVacio) {
  if (!esSesionMensajero() || !items.length) {
    lista.appendChild(crearSeccionPedidos(claseExtra, items, textoVacio));
    return;
  }
  for (const grupo of agruparItemsConsecutivosPorTienda(items)) {
    const seccion = crearSeccionPedidos(claseExtra, grupo.items, textoVacio);
    const header = document.createElement('div');
    header.className = 'pedidos-seccion-header pedidos-seccion-tienda';
    header.style.background = colorTienda(grupo.id);
    header.style.color = colorTextoSobreTienda(colorTienda(grupo.id));
    header.textContent = grupo.nombre;
    seccion.insertBefore(header, seccion.firstChild);
    lista.appendChild(seccion);
  }
}

function crearSeccionPedidos(claseExtra, items, textoVacio) {
  const seccion = document.createElement('div');
  seccion.className = `pedidos-seccion ${claseExtra}`;

  const contenido = document.createElement('div');
  contenido.className = 'pedidos-seccion-lista';

  if (items.length === 0) {
    contenido.innerHTML = `<div class="empty-state" style="padding:20px;"><p style="font-size:15px;">${textoVacio}</p></div>`;
  } else {
    items.forEach(({ pedido, index }) => contenido.appendChild(crearTarjetaPedido(pedido, index)));
  }

  seccion.appendChild(contenido);
  return seccion;
}

function crearTarjetaPedido(pedido, index) {
  const div = document.createElement("div");
  div.className = "pedido"
    + (pedido.entregado ? " entregado" : "")
    + (pedido.enCurso && !pedido.entregado ? " en-curso" : "")
    + (pedido.cancelado ? " cancelado" : "");
  const adminUi = esSesionAdmin();
  div.draggable = !pedido.entregado && !pedido.cancelado;
  div.dataset.index = index;
  div.dataset.id = pedido.id;

  const telefonoHtml = htmlTelefonosPedidoParaTarjeta(pedido) || (pedido.telefono ? String(pedido.telefono) : '');
  const valorFormato = obtenerValorAReclamarPedido(pedido).toLocaleString('es-CO');
  const btnNoEntregadoHtml = pedido.entregado
    ? `<div class="pedido-no-entregado-wrap"><button class="btn-warning" onclick="marcarNoEntregado(${index})" style="width: 100%;">${uiIcon('rotate-ccw')} No entregado</button></div>`
    : '';
  const btnNotificarClientePorteriaHtml = pedidoPendienteNotificarClientePorteria(pedido)
    ? `<div class="pedido-no-entregado-wrap"><button class="btn-notify" onclick="notificarClienteEntregaPorteria(${index}, ${pedido.id})" style="width: 100%;">${uiIcon('message-circle')} Notificar al cliente (portería)</button></div>`
    : '';
  const btnNotificarClienteNoEntregadoHtml = pedidoPendienteNotificarClienteNoEntregado(pedido)
    ? `<div class="pedido-no-entregado-wrap"><button class="btn-notify" onclick="notificarClienteNoEntregado(${index}, ${pedido.id})" style="width: 100%;">${uiIcon('message-circle')} Notificar al cliente (no entregado)</button></div>`
    : '';
  const etapaActual = obtenerEtapaPedidoUI(pedido);
  let btnRegresarEtapaHtml = '';
  if (etapaActual === 'enRuta') {
    btnRegresarEtapaHtml = `<button type="button" class="btn-info" onclick="marcarPendiente(${index})">${uiIcon('rotate-ccw')} Regresar a pendientes</button>`;
  } else if (etapaActual === 'enDestino') {
    btnRegresarEtapaHtml = `<button type="button" class="btn-info" onclick="marcarRegresarAEnRuta(${index})">${uiIcon('rotate-ccw')} Regresar a en ruta</button>`;
  } else if (etapaActual === 'finalizado') {
    btnRegresarEtapaHtml = `<button type="button" class="btn-info" onclick="marcarRegresarAEnRuta(${index})" style="width:100%;">${uiIcon('rotate-ccw')} Regresar a en ruta</button>`;
  }
  const btnReactivarCanceladoHtml = pedido.cancelado
    ? `<button class="btn-info" onclick="reactivarPedidoCancelado(${index})">${uiIcon('rotate-ccw')} Regresar a pendientes</button>`
    : '';
  const yaNotificadoPendiente =
    !pedido.enCurso &&
    !pedido.entregado &&
    !pedido.cancelado &&
    !pedidoSinTelefonoParaNotificar(pedido) &&
    (!!pedido.notificadoEnCamino || pedidoEsperaEnrutarTrasNotificar(pedido.id, idTiendaPedido(pedido)));
  const btnNotificarHtml =
    etapaActual === 'notificar' && !yaNotificadoPendiente
      ? `<button class="btn-notify" onclick="notificarEnCamino(${index}, ${pedido.id}, { abrirEnrutarDespues: true, directoWhatsApp: true, forzarReenvio: true })">${uiIcon('megaphone')} Notificar</button>`
      : '';
  const btnNotificarNuevamenteHtml = yaNotificadoPendiente
    ? `<button class="btn-notify" onclick="notificarEnCamino(${index}, ${pedido.id}, { abrirEnrutarDespues: false, directoWhatsApp: true, forzarReenvio: true })">${uiIcon('megaphone')} Volver a notificar</button>`
    : '';
  const btnEnrutarHtml = etapaActual === 'enrutar' || yaNotificadoPendiente
    ? `<button class="btn-route" onclick="enrutarConApps(${index}, ${pedido.id})">${uiIcon('route')} Enrutar</button>`
    : '';
  const btnEnrutarNuevamenteHtml =
    etapaActual === 'enRuta'
      ? `<button class="btn-route" onclick="enrutarConApps(${index}, ${pedido.id})">${uiIcon('route')} Volver a enrutar</button>`
      : '';
  const btnLlegueDestinoHtml = etapaActual === 'enRuta'
    ? `<button class="btn-primary" onclick="marcarLlegueDestino(${index}, ${pedido.id})">${uiIcon('flag')} Llegué al destino</button>`
    : '';
  const bloqueAccionesDestinoHtml = etapaActual === 'enDestino'
    ? `
      <div class="pedido-actions-row">
        <button class="btn-success" onclick="mostrarOpcionesFinalizarEntrega(${index}, ${pedido.id})">${uiIcon('circle-check')} Finalizar entrega</button>
      </div>
    `
    : '';
  const mostrarContactoCliente = etapaActual === 'enDestino';
  const mostrarSoportePedido = etapaActual === 'enRuta' || etapaActual === 'enDestino';
  const bloqueHerramientasPedidoHtml = (mostrarContactoCliente || mostrarSoportePedido)
    ? `
    <div class="pedido-tools">
      ${mostrarContactoCliente ? `
      <details class="pedido-dropdown">
        <summary class="btn-info">${uiIcon('contact')} Contacto</summary>
        <div class="pedido-dropdown-content">
          <button class="btn-success" onclick="contactarPedido(${index}, 'wa_call')">${uiIcon('message-circle')} Llamar por WhatsApp</button>
          <button class="btn-success" onclick="contactarPedido(${index}, 'wa_msg')">${uiIcon('message-circle')} Mensaje por WhatsApp</button>
          <button class="btn-info" onclick="contactarPedido(${index}, 'call')">${uiIcon('phone')} Llamada normal</button>
        </div>
      </details>` : ''}
      ${mostrarSoportePedido ? `
      <details class="pedido-dropdown">
        <summary class="btn-support">${uiIcon('headset')} Soporte</summary>
        <div class="pedido-dropdown-content">
          <button class="btn-support" onclick="soporteLlamarWhatsApp(${index})">${uiIcon('message-circle')} Llamar por WhatsApp</button>
          <button class="btn-support" onclick="mostrarOpcionesMensajeSoporte(${index})">${uiIcon('message-square')} Mensaje por WhatsApp</button>
          <button class="btn-info" onclick="soporteLlamadaNormal(${index})">${uiIcon('phone')} Llamada normal</button>
        </div>
      </details>` : ''}
    </div>`
    : '';

  const estadoTexto = pedido.entregado
    ? (pedido.noEntregado ? ' - No entregado' : ' - Entregado')
    : (pedido.cancelado ? ' - Cancelado' : (pedido.enCurso ? (pedido.llegoDestino ? ' - En destino' : ' - En ruta') : ''));

  div.innerHTML = `
    <button type="button" class="btn-danger btn-icon-only pedido-btn-cerrar" onclick="event.preventDefault(); event.stopPropagation(); preguntarEliminarPedido(${index})" title="Quitar pedido" aria-label="Quitar pedido">${uiIcon('x')}</button>
    <div class="pedido-header">
      <div class="pedido-numero">Pedido #${pedido.id}${estadoTexto}</div>
      <div class="pedido-header-btns">
        ${adminUi && !pedido.cancelado ? `<button type="button" class="btn-edit" onclick="event.preventDefault(); event.stopPropagation(); editarPedido(${index})" style="padding: 5px 10px; font-size: 12px;">${uiIcon('square-pen')} Editar</button>` : ''}
      </div>
    </div>
    <div class="pedido-cliente">${escapeHtmlTexto(String(pedido.nombre || '').trim() || 'No especificado')}</div>
    <div class="pedido-info">
      <strong>Teléfono:</strong> ${telefonoHtml || 'No especificado'}<br>
      <strong>Dirección:</strong> ${pedido.direccion || 'No especificada'}
      <button class="btn-copy-inline" onclick="copiarDireccionPedido(${index})" title="Copiar dirección">
        ${uiIcon('copy')} Copiar
      </button><br>
      <strong class="pedido-etiqueta-productos">Productos:</strong><div class="pedido-productos-lista">${htmlProductosPedidoMultilinea(pedido)}</div><div class="pedido-fila-valor"><strong>Valor:</strong> $${valorFormato}${pedido.valorModificado ? ' <span class="pedido-valor-modificado">(modificado)</span>' : ''}</div>
    </div>
    ${htmlCoincidenciasPedido(pedido, detectarCoincidenciasPedidos())}
    ${
      adminUi
        ? `<div class="pedido-asignacion"><label class="pedido-asignacion-label" for="asignSel_${idAlmacenPedido(pedido)}">${uiIcon('bike')} Asignar a mensajero</label><select id="asignSel_${idAlmacenPedido(pedido)}" class="pedido-asignacion-select" data-asign-pedido-id="${idAlmacenPedido(pedido)}" data-prev-value="${escapeHtmlAttr(String(pedido.assignedTo || ''))}" onchange="asignarPedidoDesdeSelect(this)">${htmlOpcionesMensajerosSelect(pedido)}</select></div>`
        : ''
    }
    ${bloqueHerramientasPedidoHtml}
    <div class="pedido-actions">
      ${btnNotificarHtml ? `<div class="pedido-actions-row">${btnNotificarHtml}</div>` : ''}
      ${btnNotificarNuevamenteHtml ? `<div class="pedido-actions-row">${btnNotificarNuevamenteHtml}</div>` : ''}
      ${btnEnrutarHtml ? `<div class="pedido-actions-row">${btnEnrutarHtml}</div>` : ''}
      ${btnEnrutarNuevamenteHtml ? `<div class="pedido-actions-row">${btnEnrutarNuevamenteHtml}</div>` : ''}
      ${btnRegresarEtapaHtml ? `<div class="pedido-actions-row">${btnRegresarEtapaHtml}</div>` : ''}
      ${btnLlegueDestinoHtml ? `<div class="pedido-actions-row">${btnLlegueDestinoHtml}</div>` : ''}
      ${bloqueAccionesDestinoHtml}
      ${btnReactivarCanceladoHtml ? `<div class="pedido-actions-row">${btnReactivarCanceladoHtml}</div>` : ''}
    </div>
    ${btnNotificarClientePorteriaHtml}
    ${btnNotificarClienteNoEntregadoHtml}
    ${btnNoEntregadoHtml}
  `;

  div.addEventListener('mousedown', (e) => {
    const enControl = e.target && e.target.closest && e.target.closest('button, input, textarea, select, a, .pedido-header-btns');
    div.draggable = !enControl && !pedido.entregado && !pedido.cancelado;
  });
  div.addEventListener('dragstart', (e) => {
    const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (sel && String(sel.toString() || '').trim()) {
      e.preventDefault();
      return;
    }
    handleDragStart.call(div, e);
  });
  div.addEventListener('dragover', handleDragOver);
  div.addEventListener('drop', handleDrop);
  div.addEventListener('dragend', handleDragEnd);
  return div;
}

function renderListaOrdenEntrega() {
  const listaOrden = document.getElementById('listaOrdenEntrega');
  if (!listaOrden) return;

  const pedidosActivos = pedidosVistaOperacion().filter(p => !p.entregado && !p.cancelado);
  if (pedidosActivos.length === 0) {
    listaOrden.innerHTML = '<div class="orden-vacio">No hay pedidos activos</div>';
    return;
  }

  listaOrden.innerHTML = '';
  const pintarItemOrden = (pedido) => {
    const item = document.createElement('div');
    item.className = 'orden-item';
    item.dataset.id = String(esSesionMensajero() ? idAlmacenPedido(pedido) : pedido.id);
    item.dataset.tiendaId = idTiendaPedido(pedido);
    item.draggable = false;

    const texto = document.createElement('span');
    texto.className = 'orden-item-text';
    texto.textContent = esSesionMensajero()
      ? `Pedido #${pedido.id} · ${nombreTiendaDePedido(pedido)}`
      : `Pedido #${pedido.id}`;

    const acciones = document.createElement('span');
    acciones.className = 'orden-item-acciones';
    const mkBtn = (delta, sym, titulo) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.draggable = false;
      b.className = 'orden-flecha';
      b.textContent = sym;
      b.title = titulo;
      b.setAttribute('aria-label', titulo);
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        moverPedidoUnPasoEnOrdenActiva(esSesionMensajero() ? idAlmacenPedido(pedido) : pedido.id, delta);
      });
      return b;
    };
    acciones.appendChild(mkBtn(-1, '▲', 'Subir en la ruta'));
    acciones.appendChild(mkBtn(1, '▼', 'Bajar en la ruta'));

    if (pedido.enCurso && !pedido.entregado && !pedido.cancelado) {
      const idxGlobal = indicePedidoVista(esSesionMensajero() ? idAlmacenPedido(pedido) : pedido.id);
      if (idxGlobal >= 0) {
        const bPend = document.createElement('button');
        bPend.type = 'button';
        bPend.className = 'orden-btn-a-pendiente';
        if (pedido.llegoDestino) {
          bPend.title = 'Regresar pedido a en ruta';
          bPend.setAttribute('aria-label', 'Regresar pedido a en ruta');
          bPend.addEventListener('click', (ev) => {
            ev.stopPropagation();
            ev.preventDefault();
            marcarRegresarAEnRuta(idxGlobal);
          });
        } else {
        bPend.title = 'Regresar pedido a pendientes';
        bPend.setAttribute('aria-label', 'Regresar pedido a pendientes');
        bPend.addEventListener('click', (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          marcarPendiente(idxGlobal);
        });
        }
        bPend.innerHTML = uiIcon('rotate-ccw');
        acciones.appendChild(bPend);
      }
    }

    item.appendChild(texto);
    item.appendChild(acciones);
    return item;
  };

  if (esSesionMensajero()) {
    for (const grupo of agruparItemsConsecutivosPorTienda(pedidosActivos)) {
      const titulo = document.createElement('div');
      titulo.className = 'orden-tienda-titulo';
      titulo.style.background = colorTienda(grupo.id);
      titulo.style.color = colorTextoSobreTienda(colorTienda(grupo.id));
      titulo.textContent = grupo.nombre;
      listaOrden.appendChild(titulo);
      grupo.items.forEach((pedido) => listaOrden.appendChild(pintarItemOrden(pedido)));
    }
  } else {
    pedidosActivos.forEach((pedido) => listaOrden.appendChild(pintarItemOrden(pedido)));
  }
}

function moverTiendaEnOrdenEntrega(tiendaId, delta) {
  if (!esSesionMensajero()) return;
  const tid = String(tiendaId || '');
  const orden = [];
  for (const p of pedidos) {
    const id = idTiendaPedido(p);
    if (!orden.includes(id)) orden.push(id);
  }
  const i = orden.indexOf(tid);
  const j = i + Number(delta);
  if (i < 0 || j < 0 || j >= orden.length) return;
  const tmp = orden[i];
  orden[i] = orden[j];
  orden[j] = tmp;
  const porTienda = new Map();
  for (const p of pedidos) {
    const id = idTiendaPedido(p);
    if (!porTienda.has(id)) porTienda.set(id, []);
    porTienda.get(id).push(p);
  }
  pedidos = orden.flatMap((id) => porTienda.get(id) || []);
  marcarRutaOrdenPendiente();
  guardarPedidos();
  renderPedidos();
  redibujarRutaDebounced(120);
}

/** Mueve un pedido activo una posición arriba/abajo en la lista de ruta (mismo criterio que el panel lateral). */
function moverPedidoUnPasoEnOrdenActiva(pedidoId, delta) {
  const base = pedidosVistaOperacion().filter((p) => !p.entregado && !p.cancelado);
  const actual = base.find((p) =>
    esSesionMensajero() ? idAlmacenPedido(p) === Number(pedidoId) : Number(p.id) === Number(pedidoId)
  );
  if (!actual) return;
  const activos = base;
  const i = activos.findIndex((p) =>
    esSesionMensajero() ? idAlmacenPedido(p) === Number(pedidoId) : Number(p.id) === Number(pedidoId)
  );
  if (i < 0) return;
  const j = i + delta;
  if (j < 0 || j >= activos.length) return;
  const targetId = esSesionMensajero() ? idAlmacenPedido(activos[j]) : activos[j].id;
  void (async () => {
    if (!(await advertirSiAdminReordenaAsignados([pedidoId, targetId]))) return;
    if (moverPedidoPorId(pedidoId, targetId)) {
      marcarRutaOrdenPendiente();
      guardarPedidos();
      renderPedidos();
      // Al cambiar el orden solo recalculamos la ruta; no recreamos marcadores ni reencuadramos el mapa.
      redibujarRutaDebounced(120);
      if (esSesionAdmin()) {
        void notificarMensajerosOrdenActualizado();
      }
    }
  })();
}

function idsRutaActivaMensajeroDesdeOrdenActual(uid) {
  const key = String(uid || '').trim();
  if (!key) return [];
  return pedidosDeTiendaActiva()
    .filter((p) => !p.cancelado && !p.entregado && String(p.assignedTo || '').trim() === key)
    .map((p) => idAlmacenPedido(p))
    .filter((id) => Number.isFinite(id) && id > 0);
}

async function notificarMensajerosOrdenActualizado() {
  if (!esSesionAdmin()) return;
  const activosAsignados = pedidos.filter((p) => !p.cancelado && !p.entregado && String(p.assignedTo || '').trim());
  const uids = [...new Set(activosAsignados.map((p) => String(p.assignedTo || '').trim()).filter(Boolean))];
  if (uids.length === 0) return;
  for (const uid of uids) {
    const routeIds = idsRutaActivaMensajeroDesdeOrdenActual(uid);
    if (!routeIds.length) continue;
    const m = (listaMensajerosCache || []).find((x) => String(x.id) === String(uid));
    const nombre = m ? String(m.username || uid) : String(uid);
    try {
      await apiJson(`/api/routes/${encodeURIComponent(String(uid))}`, {
        method: 'PATCH',
        body: JSON.stringify({
          routeIds,
          message: `Un administrador modificó el orden de tus pedidos asignados.`,
        }),
      });
      mostrarToast(`Se actualizó el orden para ${nombre}.`, 'success', 4500);
    } catch (e) {
      console.error(e);
      const status = e && e.status ? ` (HTTP ${e.status})` : '';
      const msg = e && e.message ? ` ${String(e.message)}` : '';
      mostrarToast(`No se pudo modificar el orden de ${nombre}.${status}${msg}`, 'warning', 9000);
    }
  }
}

function moverPedidoPorId(draggedId, targetId) {
  const draggedIndex = indicePedidoVista(draggedId);
  const targetIndex = indicePedidoVista(targetId);
  if (draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) return false;

  const [removed] = pedidos.splice(draggedIndex, 1);
  pedidos.splice(targetIndex, 0, removed);
  return true;
}

async function confirmarEnModalApp({ titulo, texto, confirmar = 'Modificar orden', cancelar = 'Cancelar' }) {
  return await new Promise((resolve) => {
    mostrarModalDecision({
      titulo,
      texto,
      textoConfirmar: confirmar,
      textoCancelar: cancelar,
      claseConfirmar: 'btn-warning',
      mostrarSecundario: false,
      onConfirmar: () => resolve(true),
      onCancelar: () => resolve(false),
    });
  });
}

async function advertirSiAdminReordenaAsignados(idsPedidos) {
  if (!esSesionAdmin()) return true;
  const uids = new Set();
  for (const pid of idsPedidos) {
    const p = pedidoVistaPorId(pid);
    const a = String(p?.assignedTo || '').trim();
    if (a) uids.add(a);
  }
  if (uids.size === 0) return true;
  const nombres = [...uids]
    .map((uid) => {
      const m = (listaMensajerosCache || []).find((x) => String(x.id) === String(uid));
      return m ? String(m.username || uid) : String(uid);
    })
    .join(', ');
  return await confirmarEnModalApp({
    titulo: 'Pedidos ya asignados',
    texto: `Estos pedidos ya fueron asignados a ${nombres}.\n\nSi modificas el orden aquí, también cambiará el orden que verá el mensajero.\n\n¿Deseas modificar el orden?`,
    confirmar: 'Sí, modificar',
    cancelar: 'No',
  });
}

/** Inserta el pedido inmediatamente antes de `beforeId` (tras quitar el arrastrado del array). */
function pedidosMismaTiendaParaRuta(idA, idB) {
  if (!esSesionMensajero()) return true;
  const a = pedidos[indicePedidoVista(idA)];
  const b = pedidos[indicePedidoVista(idB)];
  return !!(a && b && idTiendaPedido(a) === idTiendaPedido(b));
}

function moverPedidoAntesDeId(draggedId, beforeId) {
  if (Number(draggedId) === Number(beforeId)) return false;
  const draggedIndex = indicePedidoVista(draggedId);
  if (draggedIndex < 0) return false;
  const [removed] = pedidos.splice(draggedIndex, 1);
  const insertAt = indicePedidoVista(beforeId);
  if (insertAt < 0) {
    pedidos.splice(draggedIndex, 0, removed);
    return false;
  }
  pedidos.splice(insertAt, 0, removed);
  return true;
}

/** Inserta el pedido inmediatamente después de `afterId` (tras quitar el arrastrado del array). */
function moverPedidoDespuesDeId(draggedId, afterId) {
  if (Number(draggedId) === Number(afterId)) return false;
  const draggedIndex = indicePedidoVista(draggedId);
  if (draggedIndex < 0) return false;
  const [removed] = pedidos.splice(draggedIndex, 1);
  let insertAt = indicePedidoVista(afterId);
  if (insertAt < 0) {
    pedidos.splice(draggedIndex, 0, removed);
    return false;
  }
  insertAt += 1;
  pedidos.splice(insertAt, 0, removed);
  return true;
}

function ordenItemInsertBeforeDesdeClienteY(listaOrden, clientY) {
  const els = [...listaOrden.querySelectorAll('.orden-item:not(.dragging)')];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (clientY < r.top + r.height / 2) return el;
  }
  return null;
}

let ordenEntregaArrastre = null;
let ordenEntregaGhostEl = null;
let ordenEntregaPlaceholderEl = null;

function asegurarGhostOrdenEntrega() {
  if (ordenEntregaGhostEl && document.body.contains(ordenEntregaGhostEl)) return ordenEntregaGhostEl;
  const el = document.createElement('div');
  el.className = 'orden-drag-ghost';
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  ordenEntregaGhostEl = el;
  return el;
}

function actualizarGhostOrdenEntrega(clientX, clientY, pedidoId) {
  const el = asegurarGhostOrdenEntrega();
  // Solo indicador visual (sin “nota” explicativa).
  el.textContent = `Pedido #${pedidoId}`;
  const dx = 14;
  const dy = 14;
  el.style.transform = `translate(${Math.round(clientX + dx)}px, ${Math.round(clientY + dy)}px)`;
}

function ocultarGhostOrdenEntrega() {
  if (!ordenEntregaGhostEl) return;
  ordenEntregaGhostEl.style.transform = 'translate(-9999px, -9999px)';
}

function asegurarPlaceholderOrdenEntrega() {
  if (ordenEntregaPlaceholderEl && ordenEntregaPlaceholderEl.parentNode) return ordenEntregaPlaceholderEl;
  const el = document.createElement('div');
  el.className = 'orden-drop-placeholder';
  el.setAttribute('aria-hidden', 'true');
  ordenEntregaPlaceholderEl = el;
  return el;
}

function limpiarHintsOrdenEntrega(lista) {
  if (!lista) return;
  lista.querySelectorAll('.orden-item.orden-drop-hint').forEach((el) => el.classList.remove('orden-drop-hint'));
}

async function aplicarReordenListaOrdenSegunY(listaOrden, clientY, draggedId) {
  const beforeEl = ordenItemInsertBeforeDesdeClienteY(listaOrden, clientY);
  let ok = false;
  if (beforeEl) {
    const beforeId = parseInt(beforeEl.dataset.id, 10);
    if (Number.isFinite(beforeId) && (await advertirSiAdminReordenaAsignados([draggedId, beforeId]))) {
      ok = moverPedidoAntesDeId(draggedId, beforeId);
    }
  } else {
    const items = [...listaOrden.querySelectorAll('.orden-item:not(.dragging)')];
    const last = items[items.length - 1];
    if (last) {
      const afterId = parseInt(last.dataset.id, 10);
      if (Number.isFinite(afterId) && (await advertirSiAdminReordenaAsignados([draggedId, afterId]))) {
        ok = moverPedidoDespuesDeId(draggedId, afterId);
      }
    }
  }
  if (ok) {
    marcarRutaOrdenPendiente();
    guardarPedidos();
    renderPedidos();
    redibujarRutaDebounced(120);
    if (esSesionAdmin()) {
      void notificarMensajerosOrdenActualizado();
    }
  }
  return ok;
}

function restaurarItemTrasArrastreOrden(itemEl, lista) {
  if (ordenEntregaPlaceholderEl && ordenEntregaPlaceholderEl.parentNode) {
    ordenEntregaPlaceholderEl.remove();
  }
  if (itemEl) {
    itemEl.classList.remove('dragging');
    itemEl.style.display = '';
  }
  ocultarGhostOrdenEntrega();
  if (lista) limpiarHintsOrdenEntrega(lista);
  const panel = lista && lista.closest('.orden-entrega-panel');
  if (panel) panel.classList.remove('dragging-activo');
}

function activarArrastreOrdenSiCorresponde(e, snap) {
  if (snap.activo) return true;
  const dx = e.clientX - snap.startX;
  const dy = e.clientY - snap.startY;
  if (dx * dx + dy * dy < 36) return false;

  snap.activo = true;
  const { itemEl, lista, pedidoId } = snap;
  itemEl.classList.add('dragging');
  actualizarGhostOrdenEntrega(e.clientX, e.clientY, pedidoId);
  const panel = lista.closest('.orden-entrega-panel');
  if (panel) panel.classList.add('dragging-activo');

  // Placeholder en la posición original; ocultamos el item para que se vea el hueco.
  const ph = asegurarPlaceholderOrdenEntrega();
  if (itemEl.parentNode === lista) lista.insertBefore(ph, itemEl);
  itemEl.style.display = 'none';
  return true;
}

function ordenItemPointerMove(e) {
  if (!ordenEntregaArrastre || e.pointerId !== ordenEntregaArrastre.pointerId) return;
  e.preventDefault();
  const snap = ordenEntregaArrastre;
  if (!activarArrastreOrdenSiCorresponde(e, snap)) return;

  actualizarGhostOrdenEntrega(e.clientX, e.clientY, snap.pedidoId);

  // Mostrar hueco donde quedaría al soltar.
  const { lista } = snap;
  const panel = lista.closest('.orden-entrega-panel');
  const bounds = (panel || lista).getBoundingClientRect();
  if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) {
    limpiarHintsOrdenEntrega(lista);
    return;
  }
  const beforeEl = ordenItemInsertBeforeDesdeClienteY(lista, e.clientY);
  const ph = asegurarPlaceholderOrdenEntrega();
  if (beforeEl) {
    beforeEl.classList.add('orden-drop-hint');
    if (ph !== beforeEl.previousSibling) lista.insertBefore(ph, beforeEl);
  } else {
    limpiarHintsOrdenEntrega(lista);
    if (ph.parentNode !== lista || ph !== lista.lastChild) lista.appendChild(ph);
  }
}

async function ordenItemPointerEnd(e) {
  if (!ordenEntregaArrastre || e.pointerId !== ordenEntregaArrastre.pointerId) return;
  const snap = ordenEntregaArrastre;
  ordenEntregaArrastre = null;

  const { itemEl, lista, pedidoId, pointerId, activo } = snap;
  itemEl.removeEventListener('pointermove', ordenItemPointerMove);
  itemEl.removeEventListener('pointerup', ordenItemPointerEnd);
  itemEl.removeEventListener('pointercancel', ordenItemPointerEnd);
  try {
    itemEl.releasePointerCapture(pointerId);
  } catch (_err) {}

  // Clic sin arrastre: no ocultamos el ítem (solo se oculta al superar el umbral).
  if (!activo) {
    restaurarItemTrasArrastreOrden(itemEl, lista);
    return;
  }

  const panel = lista.closest('.orden-entrega-panel');
  const bounds = (panel || lista).getBoundingClientRect();
  if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) {
    restaurarItemTrasArrastreOrden(itemEl, lista);
    return;
  }

  // Usar placeholder como referencia final de inserción (más fiel que usar solo Y).
  const ph = ordenEntregaPlaceholderEl;
  let ok = false;
  if (ph && ph.parentNode === lista) {
    const after = ph.nextElementSibling;
    if (after && after.classList && after.classList.contains('orden-item')) {
      const beforeId = parseInt(after.dataset.id, 10);
      if (Number.isFinite(beforeId) && (await advertirSiAdminReordenaAsignados([pedidoId, beforeId]))) {
        ok = moverPedidoAntesDeId(pedidoId, beforeId);
      }
    } else {
      const items = [...lista.querySelectorAll('.orden-item:not(.dragging)')];
      const last = items[items.length - 1];
      if (last) {
        const afterId = parseInt(last.dataset.id, 10);
        if (Number.isFinite(afterId) && (await advertirSiAdminReordenaAsignados([pedidoId, afterId]))) {
          ok = moverPedidoDespuesDeId(pedidoId, afterId);
        }
      }
    }
  } else {
    ok = await aplicarReordenListaOrdenSegunY(lista, e.clientY, pedidoId);
  }
  restaurarItemTrasArrastreOrden(itemEl, lista);
  if (ok) {
    marcarRutaOrdenPendiente();
    guardarPedidos();
    renderPedidos();
    redibujarRutaDebounced(120);
    if (esSesionAdmin()) {
      void notificarMensajerosOrdenActualizado();
    }
  }
}

function ordenListaPointerDown(e) {
  const lista = document.getElementById('listaOrdenEntrega');
  if (!lista || e.currentTarget !== lista) return;
  const item = e.target.closest && e.target.closest('.orden-item');
  if (!item || !lista.contains(item)) return;
  // No iniciar arrastre desde botones de la fila (flechas / regresar etapa).
  if (e.target.closest && e.target.closest('.orden-item-acciones')) return;
  if (e.button !== 0) return;

  const pedidoId = parseInt(item.dataset.id, 10);
  if (!Number.isFinite(pedidoId)) return;

  e.preventDefault();
  ordenEntregaArrastre = {
    itemEl: item,
    lista,
    pedidoId,
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    activo: false
  };
  try {
    item.setPointerCapture(e.pointerId);
  } catch (_err) {}

  item.addEventListener('pointermove', ordenItemPointerMove);
  item.addEventListener('pointerup', ordenItemPointerEnd);
  item.addEventListener('pointercancel', ordenItemPointerEnd);
}

function configurarArrastrePointerOrdenEntrega() {
  const lista = document.getElementById('listaOrdenEntrega');
  if (!lista || lista.dataset.pointerOrden === '1') return;
  lista.dataset.pointerOrden = '1';
  lista.addEventListener('pointerdown', ordenListaPointerDown);
}

// --- Drag and Drop ---
let draggedElement = null;

function handleDragStart(e) {
  if (this.classList && this.classList.contains('orden-item')) {
    e.preventDefault();
    return;
  }
  if (e.target && e.target.closest && e.target.closest('.orden-flecha, button, input, textarea, select, a, .pedido-header-btns')) {
    e.preventDefault();
    return;
  }
  draggedElement = this;
  this.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/html', this.innerHTML);
  try {
    e.dataTransfer.setData('text/plain', String(this.dataset.id || ''));
  } catch (_e) {}
}

function handleDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  return false;
}

async function handleDrop(e) {
  e.stopPropagation();
  if (!draggedElement || draggedElement === this) return false;
  const draggedId = parseInt(draggedElement.dataset.id, 10);
  const targetId = parseInt(this.dataset.id, 10);
  if (
    Number.isFinite(draggedId) &&
    Number.isFinite(targetId) &&
    (await advertirSiAdminReordenaAsignados([draggedId, targetId])) &&
    moverPedidoPorId(draggedId, targetId)
  ) {
    marcarRutaOrdenPendiente();
    guardarPedidos();
    renderPedidos();
    actualizarMarcadores();
    if (esSesionAdmin()) {
      void notificarMensajerosOrdenActualizado();
    }
  }
  return false;
}

function handleDragEnd() {
  this.classList.remove('dragging');
  draggedElement = null;
}

// --- Gestión de pedidos ---

function resumenAsignacionesParaBorrar(lista) {
  const asignados = (lista || []).filter((p) => p && uidPedidoAsignado(p));
  if (asignados.length === 0) return '';
  const porNombre = new Map();
  for (const p of asignados) {
    const uid = uidPedidoAsignado(p);
    const nom = nombreMensajeroPorId(uid) || `el mensajero (id ${uid})`;
    if (!porNombre.has(nom)) porNombre.set(nom, []);
    porNombre.get(nom).push(`#${p.id}`);
  }
  const frases = [...porNombre.entries()].map(([nom, ids]) => {
    if (ids.length === 1) return `El pedido ${ids[0]} está asignado a ${nom}`;
    return `Los pedidos ${ids.join(', ')} están asignados a ${nom}`;
  });
  return (
    frases.join('. ') +
    '.\n\nSi los eliminas de todas formas, desaparecerán para todos los administradores y para el mensajero.'
  );
}

function quitarPedidoDeLaLista(pedido) {
  if (!pedido) return;
  const sid = idAlmacenPedido(pedido);
  const tid = idTiendaPedido(pedido);
  const ix = pedidos.findIndex((p) => idAlmacenPedido(p) === sid && idTiendaPedido(p) === tid);
      if (ix < 0) return;
  const copia = pedidos[ix];
  recordarPedidoEliminado(copia);
      pedidos.splice(ix, 1);
      guardarPedidos();
      renderPedidos();
      actualizarMarcadores();
  void borrarPedidoEnServidor(copia);
  void forzarSyncPedidosAhora().catch((e) => console.error(e));
}

async function borrarPedidoEnServidor(pedido) {
  if (!pedido || !getAuthToken() || !appEstaOnline()) return;
  const id = idAlmacenPedido(pedido);
  if (!id) return;
  try {
    const data = await apiJson(`/api/orders/${id}`, { method: 'DELETE' });
    aplicarMetaCatalogoDesdeServidor(data);
  } catch (e) {
    console.error(e);
  }
}

function mensajeCancelacionParaTienda(pedido) {
  const id = pedido && pedido.id != null ? pedido.id : 'N/A';
  const nombre = String(pedido?.nombre || '').trim() || 'No especificado';
  const tel = (obtenerTelefonosPedido(pedido) || []).join(' / ') || 'No especificado';
  const dir = String(pedido?.direccion || '').trim() || 'No especificada';
  const valor = obtenerValorAReclamarPedido(pedido).toLocaleString('es-CO');
  const productos = textoProductosEntregaParaSoporte(pedido);
  return `${etiquetaPedidoParaTienda(pedido)} cancelado
Cliente: ${nombre}
Teléfono: ${tel}
Dirección: ${dir}
Valor: $${valor}
Producto(s):
${productos}`;
}

function cancelarPedidoAvisandoSoloTienda(pedido) {
  if (!pedido || pedido.cancelado) return;
  pedido.cancelado = true;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  pedido.pendienteNotificarClientePorteria = false;
  pedido.pendienteNotificarClienteNoEntregado = false;
  sellarFechaOperacionPedido(pedido);
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  void persistirHistorialTrasCierrePedido(pedido);
  void forzarSyncPedidosAhora().catch((e) => console.error(e));

  const wa = obtenerSoporteWhatsApp(pedido);
  const mensaje = mensajeCancelacionParaTienda(pedido);
  if (!wa) {
    mostrarToast('Pedido cancelado. Esta tienda no tiene número de soporte y entrega. Configúralo en el perfil de admin.', 'warning', 7000);
    return;
  }
  abrirWhatsAppPreferirApp(wa, mensaje);
}

function preguntarEliminarPedido(index) {
  const pedido = pedidos[index];
  if (!pedido) return;
  const idRef = Number(pedido.id);
  const puedeMarcarCancelado = !pedido.cancelado && !pedido.entregado;
  mostrarModalDecision({
    titulo: `Pedido #${idRef}`,
    texto: puedeMarcarCancelado
      ? '¿Solo quieres eliminar este pedido o se canceló?\n\nSi se canceló, se avisa únicamente a la tienda. El cliente no recibe ningún mensaje.'
      : `¿Eliminar el pedido #${idRef}?`,
    textoConfirmar: 'Solo eliminar',
    claseConfirmar: 'btn-danger',
    textoSecundario: 'Se canceló',
    claseSecundario: 'btn-warning',
    mostrarSecundario: puedeMarcarCancelado,
    textoCancelar: 'Cerrar',
    onConfirmar: () => quitarPedidoDeLaLista(pedido),
    onSecundario: () => cancelarPedidoAvisandoSoloTienda(pedido),
    onCancelar: () => {},
  });
}

async function eliminarPedido(index) {
  preguntarEliminarPedido(index);
}

function marcarEntregado(index) {
  const pedido = pedidos[index];
  if (!pedido) return Promise.resolve();
  pedido.entregado = true;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  sellarFechaOperacionPedido(pedido);
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  return persistirHistorialTrasCierrePedido(pedido);
}

function pedidosEnRutaDeTienda(pedidoActual) {
  const claveActual = pedidoActual ? clavePedido(pedidoActual) : '';
  const tid = pedidoActual ? idTiendaPedido(pedidoActual) : String(tiendaActivaId || TIENDA_DEFAULT_ID);
  return pedidos.filter((p) => {
    if (!p || idTiendaPedido(p) !== tid) return false;
    if (!p.enCurso || p.entregado || p.cancelado) return false;
    if (claveActual && clavePedido(p) === claveActual) return false;
    return true;
  });
}

function textoPedidosEnRuta(lista) {
  return (lista || [])
    .map((p) => {
      const nombre = String(p.nombre || '').trim();
      return nombre ? `#${p.id} (${nombre})` : `#${p.id}`;
    })
    .join(', ');
}

function confirmarPasoAEnRuta(pedido, continuar) {
  if (typeof continuar !== 'function') return;
  if (!pedido || pedido.enCurso) {
    continuar();
    return;
  }
  const otros = pedidosEnRutaDeTienda(pedido);
  if (otros.length === 0) {
    continuar();
    return;
  }
  const uno = otros.length === 1;
  mostrarModalDecision({
    titulo: uno ? 'Ya hay un pedido en ruta' : 'Ya hay pedidos en ruta',
    texto:
      (uno
        ? `El pedido ${textoPedidosEnRuta(otros)} está en la sección de en ruta.`
        : `Los pedidos ${textoPedidosEnRuta(otros)} están en la sección de en ruta.`) +
      '\n\n¿Estás seguro de que quieres poner otro pedido en ruta?',
    textoConfirmar: 'Sí',
    textoCancelar: 'No',
    mostrarSecundario: false,
    claseConfirmar: 'btn-route',
    onConfirmar: () => continuar(),
    onCancelar: () => {},
  });
}

function marcarEnCurso(index) {
  const pedido = pedidos[index];
  if (!pedido || pedido.entregado || pedido.cancelado) return;
  if (!pedido.notificadoEnCamino && !pedidoSinTelefonoParaNotificar(pedido)) return;
  const estabaEnCurso = !!pedido.enCurso;
  if (pedido.posicionPendiente == null) pedido.posicionPendiente = index;
  pedido.enCurso = true;
  pedido.haSidoEnrutado = true;
  if (!pedido.hasOwnProperty('llegoDestino')) pedido.llegoDestino = false;
  if (!estabaEnCurso) {
    vistaPedidosSeleccionadaManual = true;
    vistaPedidosActual = 'enCurso';
  }
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
}

function marcarPendiente(index) {
  const pedido = pedidos[index];
  if (!pedido || pedido.entregado || pedido.cancelado) return;
  if (!pedido.enCurso) return;

  const posicionOriginal = Number.isInteger(pedido.posicionPendiente)
    ? pedido.posicionPendiente
    : null;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  // Al regresar a pendientes, permitimos volver a notificar al cliente.
  limpiarNotificacionEnCaminoPedido(pedido);

  if (posicionOriginal !== null) {
    const [movido] = pedidos.splice(index, 1);
    const destino = Math.max(0, Math.min(posicionOriginal, pedidos.length));
    pedidos.splice(destino, 0, movido);
  }

  vistaPedidosSeleccionadaManual = true;
  vistaPedidosActual = 'pendientes';
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  mostrarToast(`Pedido #${pedido.id} regresó a pendientes.`, 'info');
}

function marcarRegresarAEnRuta(index) {
  const pedido = pedidos[index];
  if (!pedido || pedido.cancelado) return;

  // Desde finalizado → en ruta
  if (pedido.entregado) {
    confirmarPasoAEnRuta(pedido, () => marcarRegresarAEnRutaConfirmado(index));
    return;
  }

  // Desde en destino → en ruta
  if (!pedido.enCurso || !pedido.llegoDestino) return;
  pedido.llegoDestino = false;
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  mostrarToast(`Pedido #${pedido.id} regresó a en ruta.`, 'info');
}

function marcarRegresarAEnRutaConfirmado(index) {
  const pedido = pedidos[index];
  if (!pedido || pedido.cancelado || !pedido.entregado) return;
    pedido.entregado = false;
    pedido.noEntregado = false;
    pedido.envioRecogido = false;
    pedido.enCurso = true;
    pedido.llegoDestino = false;
    pedido.haSidoEnrutado = true;
    pedido.metodoPagoEntrega = '';
    pedido.montoNequi = 0;
    pedido.montoDaviplata = 0;
    pedido.montoEfectivo = 0;
    pedido.dioCambio = false;
    pedido.cambioMetodo = '';
    pedido.montoCambio = 0;
    pedido.ajusteVueltasDigitales = false;
    pedido.esDevolucionCliente = false;
    pedido.montoDevolucion = 0;
    pedido.metodoDevolucion = '';
    const fechaPrev = pedido.fechaOperacion;
    pedido.fechaOperacion = null;
    limpiarEntregaPorteriaEnPedido(pedido);
    vistaPedidosSeleccionadaManual = true;
    vistaPedidosActual = 'enCurso';
    guardarPedidos();
    renderPedidos();
    actualizarMarcadores();
    if (fechaPrev) void sincronizarHistorialPorFecha(fechaPrev);
    mostrarToast(`Pedido #${pedido.id} regresó a en ruta.`, 'info');
}

function marcarNoEntregado(index) {
  const pedido = pedidos[index];
  if (!pedido) return;
  pedido.entregado = false;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  pedido.noEntregado = false;
  pedido.envioRecogido = false;
  pedido.cancelado = false;
  limpiarEntregaPorteriaEnPedido(pedido);
  limpiarNotificacionNoEntregadoEnPedido(pedido);
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
}

function marcarCancelado(index) {
  if (sesionUsuario && !esSesionAdmin()) {
    mostrarToast('Solo un administrador puede cancelar pedidos.', 'warning');
    return Promise.resolve();
  }
  const pedido = pedidos[index];
  if (!pedido || pedido.entregado || pedido.cancelado) return Promise.resolve();
  pedido.cancelado = true;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  sellarFechaOperacionPedido(pedido);
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  return persistirHistorialTrasCierrePedido(pedido);
}

function reactivarPedidoCancelado(index) {
  const pedido = pedidos[index];
  if (!pedido || !pedido.cancelado) return;
  pedido.cancelado = false;
  pedido.entregado = false;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  limpiarNotificacionEnCaminoPedido(pedido);
  vistaPedidosSeleccionadaManual = true;
  vistaPedidosActual = 'pendientes';
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  mostrarToast(`Pedido #${pedido.id} regresó a pendientes.`, 'info');
}

async function eliminarTodos() {
  if (sesionUsuario && !esSesionAdmin()) {
    mostrarToast('Solo un administrador puede vaciar la lista.', 'warning');
    return;
  }
  if (!listaMensajerosCache.length) {
    try {
      await cargarMensajerosParaAsignacion();
    } catch (_e) {}
  }
  const deEstaTienda = pedidosDeTiendaActiva();
  const avisoAsignado = resumenAsignacionesParaBorrar(deEstaTienda);
  const texto = avisoAsignado
    ? `¿Eliminar todos los pedidos de ${nombreTiendaActiva()}?\n\n${avisoAsignado}`
    : `¿Eliminar todos los pedidos de ${nombreTiendaActiva()}? Esta acción no se puede deshacer. Los de otras tiendas se conservan.`;
  mostrarModalDecision({
    titulo: 'Eliminar pedidos de esta tienda',
    texto,
    textoConfirmar: 'Eliminar',
    textoCancelar: 'Cancelar',
    claseConfirmar: 'btn-danger',
    mostrarSecundario: false,
    onConfirmar: () => {
      const tid = String(tiendaActivaId || TIENDA_DEFAULT_ID);
      const aBorrar = pedidos.filter((p) => idTiendaPedido(p) === tid);
      for (const p of aBorrar) recordarPedidoEliminado(p);
      pedidos = pedidos.filter((p) => idTiendaPedido(p) !== tid);
      vistaPedidosActual = 'pendientes';
      vistaPedidosSeleccionadaManual = false;
      guardarPedidos();
      renderPedidos();
      actualizarMarcadores();
      try {
        if (mapa) {
          mapaAjustado = false;
          mapa.invalidateSize();
          ajustarMapaConReintentos();
        }
      } catch (_e) {}
      void forzarSyncPedidosAhora().catch((e) => console.error(e));
    },
    onCancelar: () => {}
  });
}

// --- Editar pedido ---

let edicionPedidoPendiente = { index: null };

function asegurarModalEditarPedido() {
  let modal = document.getElementById('modalEditarPedido');
  const telExistente = document.getElementById('editarPedidoTelefono');
  if (modal && document.getElementById('editarPedidoNumero') && telExistente && telExistente.tagName === 'TEXTAREA') {
    return modal;
  }
  if (modal) {
    modal.remove();
    modal = null;
  }

  modal = document.createElement('div');
  modal.id = 'modalEditarPedido';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card modal-editar-pedido-card">
      <h3>Editar pedido</h3>
      <p class="modal-editar-pedido-ayuda">Puedes cambiar el número del pedido, nombre, teléfono, dirección, lista de productos (una línea por producto), valor y enlace del mapa.</p>
      <div class="modal-editar-pedido-body">
        <label class="modal-editar-pedido-label" for="editarPedidoNumero">Número del pedido</label>
        <input id="editarPedidoNumero" type="number" inputmode="numeric" min="1" step="1" class="modal-editar-pedido-input">
        <label class="modal-editar-pedido-label" for="editarPedidoNombre">Nombre</label>
        <input id="editarPedidoNombre" type="text" autocomplete="name" class="modal-editar-pedido-input">
        <label class="modal-editar-pedido-label" for="editarPedidoTelefono">Teléfono (10 dígitos; espacios y signos como . , ; ( ) - se ignoran)</label>
        <textarea id="editarPedidoTelefono" class="modal-editar-pedido-textarea" rows="2" inputmode="tel" autocomplete="tel" spellcheck="false" placeholder="Ej: 300 6023101 - 317 0775366"></textarea>
        <label class="modal-editar-pedido-label" for="editarPedidoDireccion">Dirección</label>
        <textarea id="editarPedidoDireccion" class="modal-editar-pedido-textarea" rows="3" spellcheck="true" placeholder="Dirección completa del pedido"></textarea>
        <label class="modal-editar-pedido-label" for="editarPedidoProductos">Productos (uno por línea)</label>
        <textarea id="editarPedidoProductos" class="modal-editar-pedido-textarea" rows="6" spellcheck="false"></textarea>
        <label class="modal-editar-pedido-label" for="editarPedidoValor">Valor</label>
        <input id="editarPedidoValor" type="text" inputmode="numeric" placeholder="Solo números" class="modal-editar-pedido-input">
        <label class="modal-editar-pedido-label" for="editarPedidoMapUrl">URL del mapa</label>
        <input id="editarPedidoMapUrl" type="text" placeholder="https://…" class="modal-editar-pedido-input">
      </div>
      <div class="modal-no-entregado-actions modal-editar-pedido-acciones">
        <button type="button" class="btn-primary" onclick="guardarEdicionPedido()">Guardar cambios</button>
      </div>
      <button type="button" class="modal-no-entregado-close" onclick="cerrarModalEditarPedido()">Cerrar</button>
    </div>
  `;
  document.body.appendChild(modal);
  const card = modal.querySelector('.modal-editar-pedido-card');
  if (card) {
    card.addEventListener('mousedown', (e) => e.stopPropagation());
    card.addEventListener('click', (e) => e.stopPropagation());
  }
  const v = document.getElementById('editarPedidoValor');
  if (v) vincularFormateoMilesInput(v);
  return modal;
}

function cerrarModalEditarPedido() {
  const modal = document.getElementById('modalEditarPedido');
  if (!modal) return;
  modal.style.display = 'none';
  edicionPedidoPendiente = { index: null };
}

function guardarEdicionPedido() {
  const { index, pedidoId } = edicionPedidoPendiente;
  let pedido = Number.isInteger(index) ? pedidos[index] : null;
  if (pedidoId != null && (!pedido || Number(pedido.id) !== Number(pedidoId))) {
    pedido = obtenerPedidoPorId(pedidoId, index).pedido;
  }
  if (!pedido) {
    mostrarAvisoEnApp('No se pudo guardar: vuelve a abrir Editar e intenta de nuevo.', 'Editar pedido');
    return;
  }

  const inputNumero = document.getElementById('editarPedidoNumero');
  const inputNombre = document.getElementById('editarPedidoNombre');
  const inputTel = document.getElementById('editarPedidoTelefono');
  const inputDir = document.getElementById('editarPedidoDireccion');
  const taProd = document.getElementById('editarPedidoProductos');
  const inputValor = document.getElementById('editarPedidoValor');
  const inputMapUrl = document.getElementById('editarPedidoMapUrl');

  const idActual = Number(pedido.id);
  const rawNumero = inputNumero ? String(inputNumero.value || '').trim() : '';
  if (rawNumero !== '') {
    const nuevoId = Number(rawNumero.replace(/[^\d]/g, ''));
    if (!Number.isFinite(nuevoId) || nuevoId < 1) {
      mostrarAvisoEnApp('Indica un número de pedido válido (entero mayor que 0).', 'Número de pedido');
      return;
    }
    if (nuevoId !== idActual) {
      const tid = idTiendaPedido(pedido);
      const repetido = pedidos.some(
        (p, i) => i !== index && Number(p.id) === nuevoId && idTiendaPedido(p) === tid
      );
      if (repetido) {
        mostrarAvisoEnApp(
          `El número #${nuevoId} está repetido: ya hay otro pedido con ese número.\n\nSi quieres cambiar a #${nuevoId}, es necesario eliminar el otro pedido o cambiarle el número.\n\nEl número de este pedido no se cambió.`,
          'Número de pedido repetido'
        );
        return;
      }
      pedido.id = nuevoId;
      nextPedidoId = Math.max(nextPedidoId, nuevoId + 1);
    }
  }

  pedido.nombre = inputNombre ? String(inputNombre.value || '').trim() : '';
  const telTexto = inputTel ? String(inputTel.value || '').trim() : '';
  const tels = telefonosDesdeCampoEdicion(telTexto);
  if (telTexto && !tels.length) {
    mostrarAvisoEnApp(
      'El teléfono debe quedar con 10 dígitos. Espacios y signos como . , ; ( ) - se ignoran (ej: 300.602.3101 → 3006023101). Si hay dos números, sepáralos con un guión u otro signo.',
      'Teléfono'
    );
    return;
  }
  pedido.telefonos = tels;
  pedido.telefono = tels.length <= 1 ? (tels[0] || '') : tels.join(' - ');
  pedido.direccion = inputDir ? String(inputDir.value || '').trim() : '';
  if (taProd) {
    pedido.productos = productosPedidoDesdeTextoPlano(taProd.value);
  }

  const valorIngresado = inputValor ? String(inputValor.value || '') : '';
  const valorLimpio = valorIngresado.replace(/[^\d]/g, '');
  if (valorLimpio !== '') {
    pedido.valor = valorLimpio;
  }
  const nuevaUrl = inputMapUrl ? String(inputMapUrl.value || '').trim() : '';
  if (nuevaUrl !== '') {
    pedido.mapUrl = nuevaUrl;
    const ext = extraerCoordenadas(nuevaUrl);
    if (ext) {
      pedido.coords = { lat: ext.lat, lng: ext.lng };
    } else {
      pedido.coords = null;
    }
  }

  normalizarPedidoEnMemoria(pedido);
  sincronizarAvisoTelefonoPedido(pedido);
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  cerrarModalEditarPedido();
}

function editarPedido(index) {
  if (sesionUsuario && !esSesionAdmin()) {
    mostrarToast('Solo un administrador puede editar estos datos.', 'warning');
    return;
  }
  const pedido = pedidos[index];
  if (!pedido) return;
  edicionPedidoPendiente = { index, pedidoId: pedido.id };
  const modal = asegurarModalEditarPedido();
  const inputNumero = document.getElementById('editarPedidoNumero');
  const inputNombre = document.getElementById('editarPedidoNombre');
  const inputTel = document.getElementById('editarPedidoTelefono');
  const inputDir = document.getElementById('editarPedidoDireccion');
  const taProd = document.getElementById('editarPedidoProductos');
  const inputValor = document.getElementById('editarPedidoValor');
  const inputMapUrl = document.getElementById('editarPedidoMapUrl');
  if (inputNumero) inputNumero.value = String(pedido.id || '');
  if (inputNombre) inputNombre.value = String(pedido.nombre || '');
  if (inputTel) inputTel.value = textoTelefonosPedidoParaInput(pedido) || String(pedido.telefono || '');
  if (inputDir) inputDir.value = String(pedido.direccion || '');
  if (taProd) taProd.value = lineasProductosPedidoNormalizadas(pedido).join('\n');
  if (inputValor) inputValor.value = formatearDigitosMilesEsCo(String(pedido.valor || ''));
  if (inputMapUrl) inputMapUrl.value = String(pedido.mapUrl || '');
  modal.style.display = 'flex';
}

// --- Comunicación ---

function llamar(numero) {
  if (!numero) { mostrarAvisoEnApp('No hay número de teléfono disponible', 'Contacto'); return; }
  const n = numero.toString().replace(/\D/g, '');
  if (!n) {
    mostrarToast('Número de teléfono inválido', 'warning');
    return;
  }
  window.location.href = `tel:${n}`;
}

function contactarPedido(index, accion) {
  const pedido = pedidos[index];
  if (!pedido) return;
  const tels = obtenerTelefonosPedido(pedido);
  const titulo = 'Contacto';
  seleccionarTelefonoConModal(tels, titulo, (tel) => {
    if (accion === 'call') llamar(tel);
    else if (accion === 'wa_call') whatsappLlamar(tel);
    else if (accion === 'wa_msg') whatsappMensaje(tel);
  });
}

function copiarDireccionPedido(index) {
  const pedido = pedidos[index];
  const direccion = pedido && pedido.direccion ? String(pedido.direccion).trim() : '';
  if (!direccion) {
    mostrarToast('No hay dirección para copiar', 'warning');
    return;
  }

  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(direccion)
      .then(() => mostrarToast('Dirección copiada', 'success'))
      .catch(() => mostrarToast('No se pudo copiar la dirección', 'error'));
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = direccion;
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    const ok = document.execCommand('copy');
    mostrarToast(ok ? 'Dirección copiada' : 'No se pudo copiar la dirección', ok ? 'success' : 'error');
  } catch (e) {
    mostrarToast('No se pudo copiar la dirección', 'error');
  } finally {
    document.body.removeChild(textarea);
  }
}

function whatsappLlamar(numero) {
  if (!numero) { mostrarAvisoEnApp('No hay número de teléfono disponible', 'Contacto'); return; }
  const n = numero.toString().replace(/\D/g, '');
  if (!n) {
    mostrarToast('Número de teléfono inválido', 'warning');
    return;
  }
  const wa = n.startsWith('57') ? n : `57${n}`;
  window.open(`https://wa.me/${wa}`, "_blank");
}

function whatsappMensaje(numero) {
  if (!numero) { mostrarAvisoEnApp('No hay número de teléfono disponible', 'Contacto'); return; }
  const n = numero.toString().replace(/\D/g, '');
  if (!n) {
    mostrarToast('Número de teléfono inválido', 'warning');
    return;
  }
  const wa = n.startsWith('57') ? n : `57${n}`;
  window.open(`https://wa.me/${wa}?text=Hola`, "_blank");
}

function obtenerSoporteWhatsApp(pedido) {
  const tid = pedido ? idTiendaPedido(pedido) : '';
  const limpio = tid ? digitosTelefonoConfirmacionTienda(tid) : '';
  if (!limpio) return '';
  return limpio.startsWith('57') ? limpio : `57${limpio}`;
}

function avisarSiFaltaTelefonoTienda(pedido) {
  const wa = obtenerSoporteWhatsApp(pedido);
  if (wa) return wa;
  const nombre = pedido ? nombreTiendaDePedido(pedido) : 'esta tienda';
  mostrarToast(`${nombre} no tiene número de soporte y entrega. Configúralo en el perfil de admin.`, 'warning', 7000);
  return '';
}

function soporteLlamarWhatsApp(index) {
  const pedido = pedidos[index];
  const wa = avisarSiFaltaTelefonoTienda(pedido);
  if (!wa) return;
  window.open(`https://wa.me/${wa}`, '_blank');
}

function soporteLlamadaNormal(index) {
  const pedido = pedidos[index];
  const wa = avisarSiFaltaTelefonoTienda(pedido);
  if (!wa) return;
  const limpio = wa.startsWith('57') ? wa.slice(2) : wa;
  window.location.href = `tel:+57${limpio}`;
}

let soportePendiente = { index: null };
let decisionPendiente = { onConfirmar: null, onSecundario: null, onCancelar: null };

function mostrarAvisoEnApp(texto, titulo = 'Aviso') {
  mostrarModalDecision({
    titulo,
    texto,
    mostrarConfirmar: false,
    mostrarSecundario: false,
    textoCancelar: 'Cerrar',
    onConfirmar: () => {},
    onCancelar: () => {}
  });
}

function asegurarModalMensajeSoporte() {
  let modal = document.getElementById('modalMensajeSoporte');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'modalMensajeSoporte';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card modal-soporte-card">
      <h3 id="tituloModalMensajeSoporte">Mensajes de soporte</h3>
      <div id="panelSoporteOpciones">
        <p>Selecciona el problema a reportar por WhatsApp:</p>
        <div class="modal-no-entregado-actions">
          <button type="button" class="btn-support" onclick="enviarMensajeSoporte('no_enviado')">Pedido no enviado</button>
          <button type="button" class="btn-support" onclick="enviarMensajeSoporte('pago_reportado')">Cliente reporta pago</button>
          <button type="button" class="btn-support" onclick="enviarMensajeSoporte('producto_incorrecto')">Producto incorrecto</button>
          <button type="button" class="btn-support" onclick="mostrarPanelSoporteFaltanProductos()">Faltan productos</button>
          <button type="button" class="btn-support" onclick="enviarMensajeSoporte('cliente_no_responde')">Cliente no responde</button>
          <button type="button" class="btn-info" onclick="mostrarPanelSoportePersonalizado()">Mensaje personalizado</button>
        </div>
        <button type="button" class="modal-no-entregado-close" onclick="cerrarModalMensajeSoporte()">Cerrar</button>
      </div>
      <div id="panelSoportePersonalizado" class="panel-soporte-personalizado" style="display:none;">
        <p class="soporte-personalizado-ayuda">Escribe solo el texto del medio. Debajo se añadirá &ldquo;Productos a entregar:&rdquo; y cada producto en un renglón aparte. Al copiar, pega el mensaje tú en el chat de WhatsApp.</p>
        <label for="textoSoportePersonalizado" class="qr-pedidos-label">Tu mensaje</label>
        <textarea id="textoSoportePersonalizado" class="qr-pedidos-textarea" rows="5" spellcheck="true" placeholder="Ej: Pedido #12, el cliente pide cambiar la dirección…"></textarea>
        <div class="modal-no-entregado-actions">
          <button type="button" class="btn-primary" onclick="confirmarMensajeSoportePersonalizado()">Copiar mensaje</button>
        </div>
        <button type="button" class="modal-no-entregado-close" onclick="volverPanelSoporteOpciones()">Cerrar</button>
      </div>
      <div id="panelSoporteFaltanProductos" class="panel-soporte-faltan-productos" style="display:none;">
        <p class="soporte-personalizado-ayuda">Indica qué falta: marca productos del pedido o elige &ldquo;Otro producto&rdquo; si no está en la lista.</p>
        <div class="soporte-modos-falta" role="radiogroup" aria-label="Cómo indicar el faltante">
          <label class="soporte-falta-radio-label">
            <input type="radio" name="faltaModoSoporte" value="lista" checked onchange="sincronizarModoFaltaSoporte()"> Del pedido (marca uno o varios)
          </label>
          <label class="soporte-falta-radio-label">
            <input type="radio" name="faltaModoSoporte" value="otro" onchange="sincronizarModoFaltaSoporte()"> Otro producto (escribir)
          </label>
        </div>
        <div id="wrapFaltaListaSoporte">
          <p class="qr-pedidos-label soporte-falta-subtitulo">Productos del pedido</p>
          <div id="contenedorChecksFaltanProductos" class="contenedor-checks-faltan"></div>
        </div>
        <div id="wrapFaltaOtroSoporte" class="wrap-falta-otro-soporte" style="display:none;">
          <label for="textoFaltanOtroProducto" class="qr-pedidos-label">Cuál falta</label>
          <textarea id="textoFaltanOtroProducto" class="qr-pedidos-textarea soporte-textarea-falta-otro" rows="3" spellcheck="true" placeholder="Ej: aderezo que no venía en el pedido…"></textarea>
        </div>
        <div class="modal-no-entregado-actions soporte-falta-acciones">
          <button type="button" class="btn-primary" onclick="confirmarMensajeSoporteFaltanProductos()">Enviar por WhatsApp</button>
        </div>
        <button type="button" class="modal-no-entregado-close" onclick="volverPanelSoporteOpciones()">Cerrar</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function mostrarOpcionesMensajeSoporte(index) {
  const pedido = pedidos[index];
  if (!pedido) return;
  soportePendiente = { index };
  resetVistaModalMensajeSoporte();
  const modal = asegurarModalMensajeSoporte();
  modal.style.display = 'flex';
}

function resetVistaModalMensajeSoporte() {
  const panelOp = document.getElementById('panelSoporteOpciones');
  const panelPer = document.getElementById('panelSoportePersonalizado');
  const panelFalta = document.getElementById('panelSoporteFaltanProductos');
  const ta = document.getElementById('textoSoportePersonalizado');
  const taOtro = document.getElementById('textoFaltanOtroProducto');
  const contChecks = document.getElementById('contenedorChecksFaltanProductos');
  const titulo = document.getElementById('tituloModalMensajeSoporte');
  if (panelOp) panelOp.style.display = 'block';
  if (panelPer) panelPer.style.display = 'none';
  if (panelFalta) panelFalta.style.display = 'none';
  if (ta) ta.value = '';
  if (taOtro) taOtro.value = '';
  if (contChecks) contChecks.innerHTML = '';
  const rLista = document.querySelector('input[name="faltaModoSoporte"][value="lista"]');
  const rOtro = document.querySelector('input[name="faltaModoSoporte"][value="otro"]');
  if (rLista) rLista.checked = true;
  if (rOtro) rOtro.checked = false;
  if (titulo) titulo.textContent = 'Mensajes de soporte';
  sincronizarModoFaltaSoporte();
}

function mostrarPanelSoportePersonalizado() {
  const panelOp = document.getElementById('panelSoporteOpciones');
  const panelPer = document.getElementById('panelSoportePersonalizado');
  const panelFalta = document.getElementById('panelSoporteFaltanProductos');
  const ta = document.getElementById('textoSoportePersonalizado');
  const titulo = document.getElementById('tituloModalMensajeSoporte');
  if (!panelOp || !panelPer || !ta) return;
  panelOp.style.display = 'none';
  if (panelFalta) panelFalta.style.display = 'none';
  panelPer.style.display = 'block';
  if (titulo) titulo.textContent = 'Mensaje personalizado';
  ta.value = '';
  requestAnimationFrame(() => {
    try {
      ta.focus();
    } catch (_e) {}
  });
}

function volverPanelSoporteOpciones() {
  resetVistaModalMensajeSoporte();
}

function sincronizarModoFaltaSoporte() {
  const rLista = document.querySelector('input[name="faltaModoSoporte"][value="lista"]');
  const wrapLista = document.getElementById('wrapFaltaListaSoporte');
  const wrapOtro = document.getElementById('wrapFaltaOtroSoporte');
  const ta = document.getElementById('textoFaltanOtroProducto');
  const modoLista = !!(rLista && rLista.checked);
  if (wrapLista) wrapLista.style.display = modoLista ? 'block' : 'none';
  if (wrapOtro) wrapOtro.style.display = modoLista ? 'none' : 'block';
  if (modoLista) {
    if (ta) ta.value = '';
  } else {
    document.querySelectorAll('.chk-falta-pedido').forEach((c) => {
      c.checked = false;
    });
    requestAnimationFrame(() => {
      try {
        ta?.focus();
      } catch (_e) {}
    });
  }
}

function mostrarPanelSoporteFaltanProductos() {
  const panelOp = document.getElementById('panelSoporteOpciones');
  const panelPer = document.getElementById('panelSoportePersonalizado');
  const panelFalta = document.getElementById('panelSoporteFaltanProductos');
  const titulo = document.getElementById('tituloModalMensajeSoporte');
  const { index } = soportePendiente;
  const pedido = pedidos[index];
  if (!panelOp || !panelFalta || !pedido) return;
  panelOp.style.display = 'none';
  if (panelPer) panelPer.style.display = 'none';
  panelFalta.style.display = 'block';
  if (titulo) titulo.textContent = 'Faltan productos';

  const cont = document.getElementById('contenedorChecksFaltanProductos');
  const taOtro = document.getElementById('textoFaltanOtroProducto');
  if (taOtro) taOtro.value = '';
  if (cont) {
    cont.innerHTML = '';
    const lineas = lineasProductosPedidoNormalizadas(pedido);
    lineas.forEach((txt) => {
      const row = document.createElement('div');
      row.className = 'soporte-falta-check-row';
      const lab = document.createElement('label');
      lab.className = 'soporte-falta-check-label';
      const inp = document.createElement('input');
      inp.type = 'checkbox';
      inp.className = 'chk-falta-pedido';
      inp.value = txt;
      lab.appendChild(inp);
      lab.appendChild(document.createTextNode(` ${txt}`));
      row.appendChild(lab);
      cont.appendChild(row);
    });
  }

  const rLista = document.querySelector('input[name="faltaModoSoporte"][value="lista"]');
  const rOtro = document.querySelector('input[name="faltaModoSoporte"][value="otro"]');
  const lineasPedido = lineasProductosPedidoNormalizadas(pedido);
  if (rLista && rOtro) {
    if (lineasPedido.length === 0) {
      rOtro.checked = true;
      rLista.checked = false;
    } else {
      rLista.checked = true;
      rOtro.checked = false;
    }
  }
  sincronizarModoFaltaSoporte();
  if (lineasPedido.length === 0) {
    mostrarToast('Este pedido no tiene productos en lista. Indica el faltante por texto.', 'info', 4500);
  }
}

function confirmarMensajeSoporteFaltanProductos() {
  const { index } = soportePendiente;
  const pedido = pedidos[index];
  if (!pedido) {
    cerrarModalMensajeSoporte();
    return;
  }
  const idPedido = pedido.id != null ? pedido.id : 'N/A';
  const productosPedido = textoProductosEntregaParaSoporte(pedido);
  const modoOtro = document.querySelector('input[name="faltaModoSoporte"][value="otro"]')?.checked === true;
  let lineasFaltantes = [];
  if (modoOtro) {
    const t = document.getElementById('textoFaltanOtroProducto');
    const limpio = String(t?.value || '').trim();
    if (!limpio) {
      mostrarToast('Escribe qué producto falta o elige productos del pedido.', 'warning');
      t?.focus();
      return;
    }
    lineasFaltantes = [limpio];
  } else {
    document.querySelectorAll('.chk-falta-pedido:checked').forEach((c) => {
      lineasFaltantes.push(String(c.value || '').trim());
    });
    lineasFaltantes = lineasFaltantes.filter(Boolean);
    if (lineasFaltantes.length === 0) {
      mostrarToast('Marca al menos un producto o elige "Otro producto".', 'warning');
      return;
    }
  }
  const faltantesTxt = lineasFaltantes.join('\n');
  const mensaje = `${etiquetaPedidoParaTienda(pedido)}\nEl cliente indica que le hacen falta productos.\nFaltante(s):\n${faltantesTxt}\nProducto(s) del pedido:\n${productosPedido}`;
  const wa = avisarSiFaltaTelefonoTienda(pedido);
  if (!wa) return;
  abrirWhatsAppPreferirApp(wa, mensaje);
  cerrarModalMensajeSoporte();
}

function confirmarMensajeSoportePersonalizado() {
  const { index } = soportePendiente;
  const pedido = pedidos[index];
  if (!pedido) {
    cerrarModalMensajeSoporte();
    return;
  }
  const ta = document.getElementById('textoSoportePersonalizado');
  if (!ta) return;
  const limpio = String(ta.value || '').trim();
  if (!limpio) {
    mostrarToast('Escribe un mensaje antes de enviar.', 'warning');
    ta.focus();
    return;
  }
  const idPedido = pedido.id != null ? pedido.id : 'N/A';
  const productosTxt = textoProductosEntregaParaSoporte(pedido);
  const mensaje = `${etiquetaPedidoParaTienda(pedido)} ${limpio}\nProductos a entregar:\n${productosTxt}`;
  const wa = avisarSiFaltaTelefonoTienda(pedido);
  if (!wa) return;
  void copiarTextoAlPortapapeles(mensaje, 'Mensaje copiado. Pégalo en el chat de WhatsApp.').then((copiado) => {
    if (copiado) abrirWhatsAppChat(wa);
  cerrarModalMensajeSoporte();
  });
}

function cerrarModalMensajeSoporte() {
  const modal = document.getElementById('modalMensajeSoporte');
  if (!modal) return;
  modal.style.display = 'none';
  resetVistaModalMensajeSoporte();
}

function construirMensajeSoporte(pedido, tipoProblema) {
  const etiqueta = etiquetaPedidoParaTienda(pedido);
  const productos = textoProductosEntregaParaSoporte(pedido);

  if (tipoProblema === 'no_enviado') {
    return `${etiqueta}\nNo enviado.\nProducto(s):\n${productos}`;
  }
  if (tipoProblema === 'pago_reportado') {
    return `${etiqueta}\nCliente me indica que ya realizó el pago. ¿Me confirma?\nProducto(s):\n${productos}`;
  }
  if (tipoProblema === 'producto_incorrecto') {
    return `${etiqueta}\nEl producto no es el que solicitó el cliente.\nProducto(s) enviado(s):\n${productos}`;
  }
  if (tipoProblema === 'cliente_no_responde') {
    return `${etiqueta} Cliente no responde\nProductos a entregar:\n${productos}`;
  }

  return null;
}

function enviarMensajeSoporte(tipoProblema) {
  const { index } = soportePendiente;
  const pedido = pedidos[index];
  if (!pedido) {
    cerrarModalMensajeSoporte();
    return;
  }

  const mensaje = construirMensajeSoporte(pedido, tipoProblema);
  if (!mensaje) return;

  const wa = avisarSiFaltaTelefonoTienda(pedido);
  if (!wa) return;
  abrirWhatsAppPreferirApp(wa, mensaje);
  cerrarModalMensajeSoporte();
}

function asegurarModalDecision() {
  let modal = document.getElementById('modalDecision');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'modalDecision';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card">
      <h3 id="modalDecisionTitulo">Confirmación</h3>
      <p id="modalDecisionTexto">¿Deseas continuar?</p>
      <div class="modal-no-entregado-actions">
        <button id="modalDecisionBtnConfirmar" class="btn-primary">Aceptar</button>
        <button id="modalDecisionBtnSecundario" class="btn-info">Opción 2</button>
      </div>
      <button id="modalDecisionBtnCancelar" class="modal-no-entregado-close">Cancelar</button>
    </div>
  `;
  document.body.appendChild(modal);

  const btnConfirmar = document.getElementById('modalDecisionBtnConfirmar');
  const btnSecundario = document.getElementById('modalDecisionBtnSecundario');
  const btnCancelar = document.getElementById('modalDecisionBtnCancelar');
  if (btnConfirmar) {
    btnConfirmar.onclick = () => {
      const accion = decisionPendiente.onConfirmar;
      cerrarModalDecision();
      if (typeof accion === 'function') accion();
    };
  }
  if (btnSecundario) {
    btnSecundario.onclick = () => {
      const accion = decisionPendiente.onSecundario;
      cerrarModalDecision();
      if (typeof accion === 'function') accion();
    };
  }
  if (btnCancelar) {
    btnCancelar.onclick = () => {
      const accion = decisionPendiente.onCancelar;
      cerrarModalDecision();
      if (typeof accion === 'function') accion();
    };
  }

  return modal;
}

function mostrarModalDecision(opciones) {
  const modal = asegurarModalDecision();
  try {
    document.body.appendChild(modal);
  } catch (_e) {}
  const titulo = document.getElementById('modalDecisionTitulo');
  const texto = document.getElementById('modalDecisionTexto');
  const btnConfirmar = document.getElementById('modalDecisionBtnConfirmar');
  const btnSecundario = document.getElementById('modalDecisionBtnSecundario');
  const btnCancelar = document.getElementById('modalDecisionBtnCancelar');

  if (titulo) titulo.textContent = opciones.titulo || 'Confirmación';
  if (texto) texto.textContent = opciones.texto || '¿Deseas continuar?';
  if (btnConfirmar) {
    btnConfirmar.textContent = opciones.textoConfirmar || 'Aceptar';
    btnConfirmar.className = opciones.claseConfirmar || 'btn-primary';
    btnConfirmar.style.display = opciones.mostrarConfirmar === false ? 'none' : 'inline-block';
  }
  if (btnSecundario) {
    btnSecundario.textContent = opciones.textoSecundario || 'Opción 2';
    btnSecundario.className = opciones.claseSecundario || 'btn-info';
    btnSecundario.style.display = opciones.mostrarSecundario === false ? 'none' : 'inline-block';
  }
  if (btnCancelar) {
    btnCancelar.textContent = opciones.textoCancelar || 'Cancelar';
    btnCancelar.style.display = opciones.mostrarCancelar === false ? 'none' : 'inline-block';
  }

  decisionPendiente = {
    onConfirmar: opciones.onConfirmar || null,
    onSecundario: opciones.onSecundario || null,
    onCancelar: opciones.onCancelar || null
  };

  modal.style.display = 'flex';
}

function cerrarModalDecision() {
  const modal = document.getElementById('modalDecision');
  if (!modal) return;
  modal.style.display = 'none';
  decisionPendiente = { onConfirmar: null, onSecundario: null, onCancelar: null };
}

// --- Fotos / WhatsApp Admin ---

let pagoEntregadoPendiente = {
  index: null,
  pedidoId: null,
  enviarWhatsAppAdmin: true,
  lugarEntrega: null, // 'cliente' | 'porteria'
  recibidoPor: '',
  datosPagoPendientes: null,
  cambioMetodo: '',
};

/** Evita repetir el modal automático de portería al cliente en el mismo regreso. */
const porteriaClienteModalOfrecido = new Set();
/** Evita repetir el modal automático de no entregado al cliente en el mismo regreso. */
const noEntregadoClienteModalOfrecido = new Set();
/**
 * Flujo tras portería / no entregado:
 * 1) notificar a la tienda
 * 2) notificar al cliente
 * 3) ofrecer siguiente pedido (en camino / enrutar)
 */
let flujoPostCierrePedido = null;
/** Solo avanza de fase al volver realmente desde otra app/pestaña. */
let flujoPostCierreEstabaOculto = false;

function parseMontoEntero(valor) {
  const limpio = String(valor || '').replace(/[^\d]/g, '');
  return limpio ? parseInt(limpio, 10) : 0;
}

/** Solo dígitos → texto con separador de miles (es-CO, punto). */
function formatearDigitosMilesEsCo(texto) {
  const d = String(texto || '').replace(/\D/g, '');
  if (d === '') return '';
  const n = parseInt(d, 10);
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString('es-CO');
}

/** Formatea el valor del input mientras se edita y mantiene el cursor cerca de la posición lógica. */
function aplicarFormatoMilesEnInput(input) {
  if (!input) return;
  const cursorPos = input.selectionStart ?? 0;
  const valor = String(input.value || '');
  const digitosIzquierda = valor.slice(0, cursorPos).replace(/\D/g, '').length;
  const todosDigitos = valor.replace(/\D/g, '');
  const formateado = todosDigitos === '' ? '' : parseInt(todosDigitos, 10).toLocaleString('es-CO');
  input.value = formateado;
  let nuevaPos = 0;
  if (digitosIzquierda === 0) {
    nuevaPos = 0;
  } else {
    let contados = 0;
    for (let i = 0; i < formateado.length; i++) {
      if (/\d/.test(formateado[i])) contados++;
      nuevaPos = i + 1;
      if (contados >= digitosIzquierda) break;
    }
  }
  try {
    input.setSelectionRange(nuevaPos, nuevaPos);
  } catch (_e) {}
}

function vincularFormateoMilesInput(input) {
  if (!input || input.dataset.formateoMiles === '1') return;
  input.dataset.formateoMiles = '1';
  input.addEventListener('input', () => aplicarFormatoMilesEnInput(input));
}

function mostrarPasoModalPagoEntregado(paso) {
  const contLugar = document.getElementById('pasoLugarEntrega');
  const contPago = document.getElementById('pasoMetodoPago');
  const contPorteria = document.getElementById('pasoPorteriaNombre');
  const contCambio = document.getElementById('pasoCambioPregunta');
  const contCambioDet = document.getElementById('pasoCambioDetalle');
  if (contLugar) contLugar.style.display = paso === 'lugar' ? 'block' : 'none';
  if (contPago) contPago.style.display = paso === 'pago' ? 'block' : 'none';
  if (contPorteria) contPorteria.style.display = paso === 'porteria' ? 'block' : 'none';
  if (contCambio) contCambio.style.display = paso === 'cambio' ? 'block' : 'none';
  if (contCambioDet) contCambioDet.style.display = paso === 'cambioDetalle' ? 'block' : 'none';
}

function seleccionarLugarEntregaEntregado(lugar) {
  pagoEntregadoPendiente.lugarEntrega = lugar === 'porteria' ? 'porteria' : 'cliente';
  pagoEntregadoPendiente.recibidoPor = '';
  if (pagoEntregadoPendiente.lugarEntrega === 'porteria') {
    const input = document.getElementById('porteriaRecibeNombre');
    if (input) input.value = '';
    mostrarPasoModalPagoEntregado('porteria');
    return;
  }
  mostrarPasoModalPagoEntregado('pago');
}

function confirmarNombrePorteriaEntregado() {
  const input = document.getElementById('porteriaRecibeNombre');
  const nombre = input ? String(input.value || '').trim() : '';
  if (!nombre) {
    mostrarToast('Escribe el nombre de quien recibe en portería.', 'warning');
    return;
  }
  pagoEntregadoPendiente.lugarEntrega = 'porteria';
  pagoEntregadoPendiente.recibidoPor = nombre;
  mostrarPasoModalPagoEntregado('pago');
}

function asegurarModalPagoEntregado() {
  let modal = document.getElementById('modalPagoEntregado');
  if (modal && !document.getElementById('pasoCambioPregunta')) {
    modal.remove();
    modal = null;
  }
  if (modal) return modal;

  const ocultarNequi = esSesionAdmin();
  const btnNequi = ocultarNequi ? '' : `<button class="btn-success" onclick="seleccionarMetodoPagoEntregado('nequi')">Nequi</button>`;
  const btnNequiMixto = ocultarNequi
    ? ''
    : `<button class="btn-success" onclick="seleccionarMetodoPagoEntregado('nequi_efectivo')">Nequi + Efectivo</button>`;
  const btnCambioNequi = ocultarNequi
    ? ''
    : `<button type="button" class="btn-success" onclick="seleccionarMedioCambioEntrega('nequi')">Nequi</button>`;

  modal = document.createElement('div');
  modal.id = 'modalPagoEntregado';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card modal-no-entregado-card--con-cerrar-x">
      <button type="button" class="modal-no-entregado-close-x" onclick="cerrarModalPagoEntregado()" aria-label="Cerrar">
        ${uiIcon('x')}
      </button>
      <h3>Foto evidencia entregado</h3>
      <div id="pasoLugarEntrega" style="display:block;">
        <p>¿La entrega se hizo al cliente o se dejó en portería?</p>
        <div class="modal-no-entregado-actions">
          <button class="btn-success" onclick="seleccionarLugarEntregaEntregado('cliente')">Entrega al cliente</button>
          <button class="btn-info" onclick="seleccionarLugarEntregaEntregado('porteria')">Se dejó en portería</button>
        </div>
      </div>

      <div id="pasoPorteriaNombre" style="display:none;">
        <p>Escribe el nombre de quien recibe en portería:</p>
        <input id="porteriaRecibeNombre" type="text" placeholder="Nombre de quien recibe" style="width:100%; padding:10px; border:1px solid #d1d5db; border-radius:8px; margin-bottom:8px;">
        <div class="modal-no-entregado-actions">
          <button class="btn-primary" onclick="confirmarNombrePorteriaEntregado()">Continuar</button>
          <button class="btn-warning" onclick="mostrarPasoModalPagoEntregado('lugar')">Atrás</button>
        </div>
      </div>

      <div id="pasoMetodoPago" style="display:none;">
        <p>Selecciona el método de pago del pedido:</p>
        <div class="modal-no-entregado-actions">
          ${btnNequi}
          <button class="btn-info" onclick="seleccionarMetodoPagoEntregado('efectivo')">Efectivo</button>
          <button class="btn-route" onclick="seleccionarMetodoPagoEntregado('daviplata')">Daviplata</button>
          ${btnNequiMixto}
          <button class="btn-route" onclick="seleccionarMetodoPagoEntregado('daviplata_efectivo')">Daviplata + Efectivo</button>
          <button class="btn-warning" onclick="seleccionarMetodoPagoEntregado('pagado_tienda')">Ya se pagó a la tienda</button>
          <button class="btn-info" onclick="seleccionarMetodoPagoEntregado('es_cambio')">Es un cambio</button>
        </div>
        <div id="montosMixtosPago" style="display:none; margin-top: 12px;">
          <input id="montoDigitalPago" type="text" inputmode="numeric" placeholder="Monto digital" style="width:100%; padding:10px; border:1px solid #d1d5db; border-radius:8px; margin-bottom:8px;">
          <input id="montoEfectivoPago" type="text" inputmode="numeric" placeholder="Monto en efectivo" style="width:100%; padding:10px; border:1px solid #d1d5db; border-radius:8px;">
          <button class="btn-primary" style="width:100%; margin-top:8px;" onclick="confirmarMontosMixtosPago()">Confirmar montos</button>
        </div>
        <div class="modal-no-entregado-actions" style="margin-top: 8px;">
          <button class="btn-warning" onclick="mostrarPasoModalPagoEntregado('lugar')">Atrás</button>
        </div>
      </div>

      <div id="pasoCambioPregunta" style="display:none;">
        <p>¿Se dio cambio al cliente?</p>
        <div class="modal-no-entregado-actions">
          <button type="button" class="btn-success" onclick="responderDioCambioEntrega(true)">Sí, se dio cambio</button>
          <button type="button" class="btn-info" onclick="responderDioCambioEntrega(false)">No se dio cambio</button>
          <button type="button" class="btn-warning" onclick="volverAMetodoPagoDesdeCambio()">Atrás</button>
        </div>
      </div>

      <div id="pasoCambioDetalle" style="display:none;">
        <p>¿Cómo se entregó el cambio?</p>
        <div class="modal-no-entregado-actions" id="mediosCambioEntregaBtns">
          <button type="button" class="btn-info" onclick="seleccionarMedioCambioEntrega('efectivo')">Efectivo</button>
          ${btnCambioNequi}
          <button type="button" class="btn-route" onclick="seleccionarMedioCambioEntrega('daviplata')">Daviplata</button>
        </div>
        <p id="medioCambioSeleccionadoTxt" class="modal-editar-pedido-ayuda" style="margin-top:10px;"></p>
        <label class="modal-editar-pedido-label" for="montoCambioEntrega">¿De cuánto fue el cambio?</label>
        <input id="montoCambioEntrega" type="text" inputmode="numeric" placeholder="Ej: 5.000" style="width:100%; padding:10px; border:1px solid #d1d5db; border-radius:8px; margin-bottom:8px;">
        <div class="modal-no-entregado-actions">
          <button type="button" class="btn-primary" onclick="confirmarCambioEntrega()">Confirmar cambio</button>
          <button type="button" class="btn-warning" onclick="mostrarPasoModalPagoEntregado('cambio')">Atrás</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  vincularFormateoMilesInput(document.getElementById('montoDigitalPago'));
  vincularFormateoMilesInput(document.getElementById('montoEfectivoPago'));
  vincularFormateoMilesInput(document.getElementById('montoCambioEntrega'));
  return modal;
}

function cerrarModalPagoEntregado() {
  const modal = document.getElementById('modalPagoEntregado');
  if (!modal) return;
  modal.style.display = 'none';
  mostrarPasoModalPagoEntregado('lugar');
  const contenedorMontos = document.getElementById('montosMixtosPago');
  const inputDigital = document.getElementById('montoDigitalPago');
  const inputEfectivo = document.getElementById('montoEfectivoPago');
  const inputCambio = document.getElementById('montoCambioEntrega');
  const txtMedio = document.getElementById('medioCambioSeleccionadoTxt');
  if (contenedorMontos) contenedorMontos.style.display = 'none';
  if (inputDigital) inputDigital.value = '';
  if (inputEfectivo) inputEfectivo.value = '';
  if (inputCambio) inputCambio.value = '';
  if (txtMedio) txtMedio.textContent = '';
  if (pagoEntregadoPendiente) {
    pagoEntregadoPendiente.datosPagoPendientes = null;
    pagoEntregadoPendiente.cambioMetodo = '';
  }
}

function textoMetodoPagoEntregaPedido(pedido) {
  const metodo = pedido?.metodoPagoEntrega || '';
  if (metodo === 'nequi') return 'Nequi';
  if (metodo === 'efectivo') return 'Efectivo';
  if (metodo === 'daviplata') return 'Daviplata';
  if (metodo === 'nequi_efectivo') {
    return `Nequi + Efectivo (Nequi: $${Number(pedido.montoNequi || 0).toLocaleString('es-CO')}, Efectivo: $${Number(pedido.montoEfectivo || 0).toLocaleString('es-CO')})`;
  }
  if (metodo === 'daviplata_efectivo') {
    return `Daviplata + Efectivo (Daviplata: $${Number(pedido.montoDaviplata || 0).toLocaleString('es-CO')}, Efectivo: $${Number(pedido.montoEfectivo || 0).toLocaleString('es-CO')})`;
  }
  if (metodo === 'pagado_tienda') return 'Ya se pagó a la tienda';
  if (metodo === 'es_cambio') return 'Es un cambio';
  if (metodo === 'devolucion' || pedido?.esDevolucionCliente) {
    const medio = textoMedioDevolucionCliente(pedido.metodoDevolucion);
    const monto = Number(pedido.montoDevolucion || 0);
    return `Devolución al cliente (${medio}: $${monto.toLocaleString('es-CO')})`;
  }
  return 'No especificado';
}

function construirMensajeEntregaRegistrada(pedido, paraTienda) {
  if (!pedido) return '';
  if (paraTienda && pedido.mensajeEntregaPorteria) return String(pedido.mensajeEntregaPorteria);
  const pedidoId = pedido.id != null ? pedido.id : 'N/A';
  const etiqueta = paraTienda ? etiquetaPedidoParaTienda(pedido) : `Pedido #${pedidoId}`;
  const montoNequi = Number(pedido.montoNequi || 0);
  const montoDav = Number(pedido.montoDaviplata || 0);
  const montoEfectivo = Number(pedido.montoEfectivo || 0);
  const montoRecibido = montoNequi + montoDav + montoEfectivo;
  const productosEntregados = textoProductosEntregaParaSoporte(pedido);
  const metodoPagoTexto = textoMetodoPagoEntregaPedido(pedido);
  const metodo = pedido.metodoPagoEntrega || '';
  const detalleMonto =
    metodo === 'pagado_tienda'
      ? 'No aplica (ya se pagó a la tienda)'
      : metodo === 'es_cambio'
        ? 'No aplica (es un cambio)'
        : metodo === 'devolucion' || pedido.esDevolucionCliente
          ? `Devolución $${Number(pedido.montoDevolucion || 0).toLocaleString('es-CO')}`
        : `$${montoRecibido.toLocaleString('es-CO')}`;
  const recibidoPor = String(pedido.porteriaRecibidoPor || '').trim();
  const detalleEntrega =
    pedido.lugarEntregaFinal === 'porteria' && recibidoPor
      ? `Entregado en portería. Recibe: ${recibidoPor}`
      : '';
  const lineaValor =
    pedido.valorModificado
      ? `Valor modificado: sí${
          pedido.valorOriginal != null && String(pedido.valorOriginal).trim() !== ''
            ? ` (antes $${Number(String(pedido.valorOriginal).replace(/\D/g, '') || 0).toLocaleString('es-CO')} → ahora $${Number(String(pedido.valor || 0).replace(/\D/g, '') || 0).toLocaleString('es-CO')})`
            : ''
        }`
      : 'Valor modificado: no';
  const lineaCambio = textoLineaCambioEntregaPedido(pedido);
  let lineasDesglose = '';
  if (metodo !== 'pagado_tienda' && metodo !== 'es_cambio' && metodo !== 'devolucion' && !pedido.esDevolucionCliente) {
    const partes = [];
    if (montoEfectivo) partes.push(`Efectivo ${formatearMontoConSigno(montoEfectivo)}`);
    if (montoNequi) partes.push(`Nequi ${formatearMontoConSigno(montoNequi)}`);
    if (montoDav) partes.push(`Daviplata ${formatearMontoConSigno(montoDav)}`);
    if (partes.length) lineasDesglose = `\nDesglose: ${partes.join(' · ')}`;
  }
  return `${etiqueta} entregado${detalleEntrega ? `\n${detalleEntrega}` : ''}
Monto recibido: ${detalleMonto}${lineasDesglose}
${lineaValor}
${lineaCambio}
Producto(s) entregado(s):
${productosEntregados}
Método de pago: ${metodoPagoTexto}`;
}

function textoMedioCambioEntrega(medio) {
  if (medio === 'nequi') return 'Nequi';
  if (medio === 'daviplata') return 'Daviplata';
  if (medio === 'efectivo') return 'Efectivo';
  return 'No especificado';
}

function textoMedioDevolucionCliente(medio) {
  return textoMedioCambioEntrega(medio);
}

function textoLineaCambioEntregaPedido(pedido) {
  if (!pedido) return 'Cambio entregado: no';
  const metodo = String(pedido.metodoPagoEntrega || '');
  if (metodo === 'pagado_tienda' || metodo === 'es_cambio' || metodo === 'devolucion' || pedido.esDevolucionCliente) {
    return 'Cambio entregado: no aplica';
  }
  if (!pedido.dioCambio) return 'Cambio entregado: no';
  const monto = Number(pedido.montoCambio || 0);
  const medio = textoMedioCambioEntrega(pedido.cambioMetodo);
  return `Cambio entregado: sí (${medio}: $${monto.toLocaleString('es-CO')})`;
}

function pieMensajeClientePorteria() {
  return 'Cualquier duda o inquietud, comunicarse con las personas que le vendieron.';
}

function construirMensajeEntregaPorteriaCliente(pedido) {
  const base = construirMensajeEntregaRegistrada(pedido, false);
  if (!base) return pieMensajeClientePorteria();
  return `${base}\n\n${pieMensajeClientePorteria()}`;
}

function pedidoPendienteNotificarClientePorteria(pedido) {
  return !!(
    pedido &&
    pedido.entregado &&
    pedido.lugarEntregaFinal === 'porteria' &&
    pedido.pendienteNotificarClientePorteria
  );
}

function guardarEntregaPorteriaEnPedido(pedido, mensaje, recibidoPor) {
  if (!pedido) return;
  pedido.lugarEntregaFinal = 'porteria';
  pedido.porteriaRecibidoPor = String(recibidoPor || '').trim();
  pedido.mensajeEntregaPorteria = String(mensaje || '');
  pedido.pendienteNotificarClientePorteria = true;
  pedido.clienteNotificadoPorteria = false;
}

function limpiarEntregaPorteriaEnPedido(pedido) {
  if (!pedido) return;
  pedido.lugarEntregaFinal = 'cliente';
  pedido.porteriaRecibidoPor = '';
  pedido.mensajeEntregaPorteria = '';
  pedido.pendienteNotificarClientePorteria = false;
  pedido.clienteNotificadoPorteria = false;
}

function limpiarFlujoPostCierrePedido() {
  flujoPostCierrePedido = null;
  flujoPostCierreEstabaOculto = false;
}

function iniciarFlujoPostCierrePedido({ pedidoId, tipo, mensajeTienda, enviarWhatsAppAdmin = true, tiendaId }) {
  flujoPostCierrePedido = {
    pedidoId,
    tiendaId: String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID),
    tipo, // 'porteria' | 'no_entregado'
    mensajeTienda: String(mensajeTienda || ''),
    enviarWhatsAppAdmin: enviarWhatsAppAdmin !== false,
    fase: 'enviar_tienda',
  };
  if (tipo === 'porteria') porteriaClienteModalOfrecido.delete(Number(pedidoId));
  if (tipo === 'no_entregado') noEntregadoClienteModalOfrecido.delete(Number(pedidoId));
  // Primero tienda; al regresar se pregunta por el cliente.
  window.setTimeout(() => {
    enviarMensajeTiendaFlujoPostCierre();
  }, 0);
}

function toastMensajeTiendaFlujo(tipo) {
  if (tipo === 'no_entregado') {
    return 'Mensaje copiado. Pégalo en el chat de la tienda (no entregado).';
  }
  return 'Mensaje copiado. Pégalo en el chat de la tienda y adjunta la foto de entrega.';
}

function enviarMensajeTiendaFlujoPostCierre() {
  const flujo = flujoPostCierrePedido;
  if (!flujo) return;
  if (!flujo.enviarWhatsAppAdmin) {
    flujo.fase = 'preguntar_cliente';
    window.setTimeout(() => ofrecerNotificarClienteTrasCierrePedido(), 0);
    return;
  }
  const pedidoFlujo = obtenerPedidoPorId(flujo.pedidoId, null, flujo.tiendaId).pedido;
  const numeroAdmin = avisarSiFaltaTelefonoTienda(pedidoFlujo);
  const mensaje = String(flujo.mensajeTienda || '');
  flujo.fase = 'esperando_retorno_tienda';
  flujoPostCierreEstabaOculto = false;
  void copiarTextoAlPortapapeles(mensaje, toastMensajeTiendaFlujo(flujo.tipo));
  // Chat vacío: el mensajero pega el texto (y adjunta la foto).
  if (numeroAdmin) abrirWhatsAppChat(numeroAdmin);
}

function continuarConSiguientePedidoTrasCierre() {
  const flujo = flujoPostCierrePedido;
  const excluir = flujo ? flujo.pedidoId : null;
  limpiarFlujoPostCierrePedido();
  if (excluir == null) return;
  const cerrado = flujo
    ? obtenerPedidoPorId(flujo.pedidoId, null, flujo.tiendaId).pedido
    : null;
  notificarSiguientePedido(cerrado || excluir);
}

function ofrecerNotificarClienteTrasCierrePedido() {
  const flujo = flujoPostCierrePedido;
  if (!flujo || flujo.fase !== 'preguntar_cliente') return false;
  if (hayModalBloqueandoNotificacionCliente()) return false;

  const pedido = obtenerPedidoPorId(flujo.pedidoId, null, flujo.tiendaId).pedido;
  if (!pedido) {
    continuarConSiguientePedidoTrasCierre();
    return false;
  }

  if (flujo.tipo === 'porteria') {
    if (!pedidoPendienteNotificarClientePorteria(pedido)) {
      continuarConSiguientePedidoTrasCierre();
      return false;
    }
    const id = Number(pedido.id);
    const indexFinal = indicePedidoEnTienda(id, flujo.tiendaId);
    mostrarModalDecision({
      titulo: 'Notificar al cliente',
      texto: `El pedido #${pedido.id} quedó en portería.\n¿Quieres notificarle al cliente?`,
      textoConfirmar: 'Sí, notificar',
      claseConfirmar: 'btn-notify',
      textoSecundario: 'No, notificar',
      claseSecundario: 'btn-info',
      mostrarCancelar: false,
      onConfirmar: () => notificarClienteEntregaPorteria(indexFinal >= 0 ? indexFinal : 0, pedido.id),
      onSecundario: () => declinarNotificarClientePorteria(pedido),
      onCancelar: () => {}
    });
    return true;
  }

  if (flujo.tipo === 'no_entregado') {
    if (!pedidoPendienteNotificarClienteNoEntregado(pedido)) {
      continuarConSiguientePedidoTrasCierre();
      return false;
    }
    const id = Number(pedido.id);
    const indexFinal = indicePedidoEnTienda(id, flujo.tiendaId);
    mostrarModalDecision({
      titulo: 'Notificar al cliente',
      texto: `El pedido #${pedido.id} no fue entregado.\n¿Quieres notificarle al cliente?`,
      textoConfirmar: 'Sí, notificar',
      claseConfirmar: 'btn-notify',
      textoSecundario: 'No, notificar',
      claseSecundario: 'btn-info',
      mostrarCancelar: false,
      onConfirmar: () => notificarClienteNoEntregado(indexFinal >= 0 ? indexFinal : 0, pedido.id),
      onSecundario: () => declinarNotificarClienteNoEntregado(pedido),
      onCancelar: () => {}
    });
    return true;
  }

  return false;
}

function continuarConSiguientePedidoTrasCliente() {
  continuarConSiguientePedidoTrasCierre();
}

function declinarNotificarClientePorteria(pedido) {
  if (!pedido) return;
  pedido.pendienteNotificarClientePorteria = false;
  guardarPedidos();
  renderPedidos();
  continuarConSiguientePedidoTrasCierre();
}

function declinarNotificarClienteNoEntregado(pedido) {
  if (!pedido) return;
  pedido.pendienteNotificarClienteNoEntregado = false;
  guardarPedidos();
  renderPedidos();
  continuarConSiguientePedidoTrasCierre();
}

function notificarClienteEntregaPorteria(index, pedidoId) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal || !pedidoPendienteNotificarClientePorteria(pedidoFinal)) {
    mostrarToast('No hay mensaje de portería pendiente para este pedido.', 'warning');
    return;
  }
  const mensaje = construirMensajeEntregaPorteriaCliente(pedidoFinal);
  const tels = obtenerTelefonosPedido(pedidoFinal);
  if (!tels.length) {
    mostrarAvisoEnApp('No hay número de teléfono del cliente disponible', 'Notificación');
    return;
  }
  seleccionarTelefonoConModal(tels, 'Notificar al cliente', (telElegido) => {
    abrirWhatsAppConTexto(telElegido, mensaje);
    pedidoFinal.pendienteNotificarClientePorteria = false;
    pedidoFinal.clienteNotificadoPorteria = true;
    porteriaClienteModalOfrecido.add(Number(pedidoFinal.id));
    if (
      flujoPostCierrePedido &&
      Number(flujoPostCierrePedido.pedidoId) === Number(pedidoFinal.id) &&
      (!flujoPostCierrePedido.tiendaId ||
        String(flujoPostCierrePedido.tiendaId) === idTiendaPedido(pedidoFinal))
    ) {
      flujoPostCierrePedido.fase = 'esperando_retorno_cliente';
      flujoPostCierreEstabaOculto = false;
    }
    guardarPedidos();
    renderPedidos();
    mostrarToast('Mensaje enviado al cliente por WhatsApp.', 'success');
  });
}

function ofrecerNotificarClientePorteriaSiPendiente() {
  if (flujoPostCierrePedido && flujoPostCierrePedido.fase === 'preguntar_cliente') {
    return ofrecerNotificarClienteTrasCierrePedido();
  }
  const pendiente = pedidosVistaOperacion().find((p) => pedidoPendienteNotificarClientePorteria(p));
  if (!pendiente) return false;
  const id = Number(pendiente.id);
  if (porteriaClienteModalOfrecido.has(id)) return false;
  if (hayModalBloqueandoNotificacionCliente()) return false;

  porteriaClienteModalOfrecido.add(id);
  const indexFinal = indicePedidoEnTienda(id);
  mostrarModalDecision({
    titulo: 'Notificar al cliente',
    texto: `El pedido #${pendiente.id} quedó en portería.\n¿Quieres notificarle al cliente?`,
    textoConfirmar: 'Sí, notificar',
    claseConfirmar: 'btn-notify',
    textoSecundario: 'No, notificar',
    claseSecundario: 'btn-info',
    mostrarCancelar: false,
    onConfirmar: () => notificarClienteEntregaPorteria(indexFinal >= 0 ? indexFinal : 0, pendiente.id),
    onSecundario: () => declinarNotificarClientePorteria(pendiente),
    onCancelar: () => {}
  });
  return true;
}

function despedidaPorHoraDispositivo() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'que tenga buen día';
  if (h >= 12 && h < 19) return 'que tenga buena tarde';
  return 'que tenga buena noche';
}

function pieMensajeClienteTienda() {
  return `Cualquier duda o inquietud, por favor comunicarse con la tienda, ${despedidaPorHoraDispositivo()}.`;
}

function construirMensajeNoEntregadoTienda(pedido, pedidoId, enUbicacion, motivo) {
  const productos = textoProductosEntregaParaSoporte(pedido);
  const ubicacionTxt = enUbicacion
    ? 'Estuve en el punto de entrega'
    : 'No fui al punto de entrega';
  const motivoTxt = String(motivo || '').trim();
  return `${etiquetaPedidoParaTienda(pedido)} no entregado
Ubicación: ${ubicacionTxt}
Motivo: ${motivoTxt}
Producto(s):
${productos}`;
}

function construirMensajeNoEntregadoCliente(pedido) {
  const base = String(pedido?.mensajeNoEntregadoTienda || '').trim();
  if (!base) return pieMensajeClienteTienda();
  return `${base}\n\n${pieMensajeClienteTienda()}`;
}

function pedidoPendienteNotificarClienteNoEntregado(pedido) {
  return !!(
    pedido &&
    pedido.entregado &&
    pedido.noEntregado &&
    pedido.pendienteNotificarClienteNoEntregado
  );
}

function guardarNoEntregadoNotificacionEnPedido(pedido, mensajeTienda, motivo, enUbicacion) {
  if (!pedido) return;
  pedido.motivoNoEntregado = String(motivo || '').trim();
  pedido.mensajeNoEntregadoTienda = String(mensajeTienda || '');
  pedido.pendienteNotificarClienteNoEntregado = true;
  pedido.clienteNotificadoNoEntregado = false;
  pedido.envioRecogido = !!enUbicacion;
}

function limpiarNotificacionNoEntregadoEnPedido(pedido) {
  if (!pedido) return;
  pedido.motivoNoEntregado = '';
  pedido.mensajeNoEntregadoTienda = '';
  pedido.pendienteNotificarClienteNoEntregado = false;
  pedido.clienteNotificadoNoEntregado = false;
}

function hayModalBloqueandoNotificacionCliente() {
  const ids = ['modalDecision', 'modalPagoEntregado', 'modalNoEntregado', 'modalDevolucionCliente'];
  return ids.some((id) => {
    const el = document.getElementById(id);
    return el && el.style.display === 'flex';
  });
}

function notificarClienteNoEntregado(index, pedidoId) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal || !pedidoPendienteNotificarClienteNoEntregado(pedidoFinal)) {
    mostrarToast('No hay mensaje de no entregado pendiente para este pedido.', 'warning');
    return;
  }
  const mensaje = construirMensajeNoEntregadoCliente(pedidoFinal);
  const tels = obtenerTelefonosPedido(pedidoFinal);
  if (!tels.length) {
    mostrarAvisoEnApp('No hay número de teléfono del cliente disponible', 'Notificación');
    return;
  }
  seleccionarTelefonoConModal(tels, 'Notificar al cliente', (telElegido) => {
    abrirWhatsAppConTexto(telElegido, mensaje);
    pedidoFinal.pendienteNotificarClienteNoEntregado = false;
    pedidoFinal.clienteNotificadoNoEntregado = true;
    noEntregadoClienteModalOfrecido.add(Number(pedidoFinal.id));
    if (
      flujoPostCierrePedido &&
      Number(flujoPostCierrePedido.pedidoId) === Number(pedidoFinal.id) &&
      (!flujoPostCierrePedido.tiendaId ||
        String(flujoPostCierrePedido.tiendaId) === idTiendaPedido(pedidoFinal))
    ) {
      flujoPostCierrePedido.fase = 'esperando_retorno_cliente';
      flujoPostCierreEstabaOculto = false;
    }
    guardarPedidos();
    renderPedidos();
    mostrarToast('Mensaje enviado al cliente por WhatsApp.', 'success');
  });
}

function ofrecerNotificarClienteNoEntregadoSiPendiente() {
  if (flujoPostCierrePedido && flujoPostCierrePedido.fase === 'preguntar_cliente') {
    return ofrecerNotificarClienteTrasCierrePedido();
  }
  const pendiente = pedidosVistaOperacion().find((p) => pedidoPendienteNotificarClienteNoEntregado(p));
  if (!pendiente) return false;
  const id = Number(pendiente.id);
  if (noEntregadoClienteModalOfrecido.has(id)) return false;
  if (hayModalBloqueandoNotificacionCliente()) return false;

  noEntregadoClienteModalOfrecido.add(id);
  const indexFinal = indicePedidoEnTienda(id);
  mostrarModalDecision({
    titulo: 'Notificar al cliente',
    texto: `El pedido #${pendiente.id} no fue entregado.\n¿Quieres notificarle al cliente?`,
    textoConfirmar: 'Sí, notificar',
    claseConfirmar: 'btn-notify',
    textoSecundario: 'No, notificar',
    claseSecundario: 'btn-info',
    mostrarCancelar: false,
    onConfirmar: () => notificarClienteNoEntregado(indexFinal >= 0 ? indexFinal : 0, pendiente.id),
    onSecundario: () => declinarNotificarClienteNoEntregado(pendiente),
    onCancelar: () => {}
  });
  return true;
}

function configurarRetornoNotificarClientePorteria() {
  if (configurarRetornoNotificarClientePorteria._listo) return;
  configurarRetornoNotificarClientePorteria._listo = true;
  const avanzarTrasRetornoReal = () => {
    if (hayModalBloqueandoNotificacionCliente()) return;

    if (ofrecerSegundoTelefonoTrasNotificacionSiPendiente()) return;
    if (ofrecerEnrutarTrasNotificacionSiPendiente()) return;

    const flujo = flujoPostCierrePedido;
    if (flujo) {
      if (flujo.fase === 'esperando_retorno_tienda') {
        flujo.fase = 'preguntar_cliente';
        ofrecerNotificarClienteTrasCierrePedido();
        return;
      }
      if (flujo.fase === 'preguntar_cliente') {
        ofrecerNotificarClienteTrasCierrePedido();
        return;
      }
      if (flujo.fase === 'esperando_retorno_cliente' || flujo.fase === 'listo_siguiente') {
        continuarConSiguientePedidoTrasCierre();
        return;
      }
      if (flujo.fase === 'enviar_tienda') {
        enviarMensajeTiendaFlujoPostCierre();
        return;
      }
    }

    const ofrecioPorteria = ofrecerNotificarClientePorteriaSiPendiente();
    if (ofrecioPorteria) return;
    ofrecerNotificarClienteNoEntregadoSiPendiente();
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flujoPostCierreEstabaOculto = true;
      return;
    }
    if (document.visibilityState !== 'visible') return;
    if (!flujoPostCierreEstabaOculto && flujoPostCierrePedido && flujoPostCierrePedido.fase !== 'preguntar_cliente') {
      return;
    }
    flujoPostCierreEstabaOculto = false;
    avanzarTrasRetornoReal();
  });
  window.addEventListener('focus', () => {
    if (!flujoPostCierreEstabaOculto && flujoPostCierrePedido && flujoPostCierrePedido.fase !== 'preguntar_cliente') {
      return;
    }
    if (flujoPostCierreEstabaOculto) flujoPostCierreEstabaOculto = false;
    avanzarTrasRetornoReal();
  });
  window.addEventListener('pageshow', () => {
    flujoPostCierreEstabaOculto = false;
    avanzarTrasRetornoReal();
  });
}

function fotoEntregado(index, pedidoId) {
  pagoEntregadoPendiente = {
    index,
    pedidoId,
    enviarWhatsAppAdmin: true,
    lugarEntrega: null,
    recibidoPor: '',
    datosPagoPendientes: null,
    cambioMetodo: '',
  };
  const modal = asegurarModalPagoEntregado();
  mostrarPasoModalPagoEntregado('lugar');
  modal.style.display = 'flex';
}

let devolucionPendiente = { index: null, pedidoId: null };

function asegurarModalDevolucionCliente() {
  let modal = document.getElementById('modalDevolucionCliente');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'modalDevolucionCliente';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card modal-no-entregado-card--con-cerrar-x">
      <button type="button" class="modal-no-entregado-close-x" onclick="cerrarModalDevolucionCliente()" aria-label="Cerrar">
        ${uiIcon('x')}
      </button>
      <h3>Foto devolución</h3>
      <p>Indica el monto a regresarle al cliente y el método de devolución.</p>
      <label class="modal-editar-pedido-label" for="montoDevolucionCliente">Monto a regresar</label>
      <input id="montoDevolucionCliente" type="text" inputmode="numeric" placeholder="Ej: 20.000" style="width:100%; padding:10px; border:1px solid #d1d5db; border-radius:8px; margin-bottom:12px;">
      <p>Método de devolución</p>
      <div class="modal-no-entregado-actions">
        <button type="button" class="btn-info" onclick="confirmarDevolucionCliente('efectivo')">Efectivo</button>
        <button type="button" class="btn-success" onclick="confirmarDevolucionCliente('nequi')">Nequi</button>
        <button type="button" class="btn-route" onclick="confirmarDevolucionCliente('daviplata')">Daviplata</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  vincularFormateoMilesInput(document.getElementById('montoDevolucionCliente'));
  return modal;
}

function mostrarModalDevolucionCliente(index, pedidoId) {
  devolucionPendiente = { index, pedidoId };
  const modal = asegurarModalDevolucionCliente();
  const input = document.getElementById('montoDevolucionCliente');
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 50);
  }
  modal.style.display = 'flex';
}

function cerrarModalDevolucionCliente() {
  const modal = document.getElementById('modalDevolucionCliente');
  if (modal) modal.style.display = 'none';
  devolucionPendiente = { index: null, pedidoId: null };
}

function confirmarDevolucionCliente(metodo) {
  const { index, pedidoId } = devolucionPendiente;
  if (!['efectivo', 'nequi', 'daviplata'].includes(String(metodo || ''))) return;
  const input = document.getElementById('montoDevolucionCliente');
  const monto = parseMontoEntero(input && input.value);
  if (!monto || monto < 1) {
    mostrarToast('Indica el monto a regresarle al cliente.', 'warning');
    if (input) input.focus();
    return;
  }
  const indexGuardado = index;
  const idGuardado = pedidoId;
  cerrarModalDevolucionCliente();
  registrarDevolucionCliente(indexGuardado, idGuardado, monto, metodo);
}

function construirMensajeDevolucionTienda(pedido) {
  const pedidoId = pedido && pedido.id != null ? pedido.id : 'N/A';
  const monto = Number(pedido.montoDevolucion || 0);
  const medio = textoMedioDevolucionCliente(pedido.metodoDevolucion);
  const productos = textoProductosEntregaParaSoporte(pedido);
  return `${etiquetaPedidoParaTienda(pedido)} — devolución al cliente
Monto a regresar: $${monto.toLocaleString('es-CO')}
Método de devolución: ${medio}
Producto(s):
${productos}`;
}

async function registrarDevolucionCliente(index, pedidoId, monto, metodo) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  if (!pedido) return;
  if (!pedido) return;

  const montoNum = Number(monto || 0);
  pedido.noEntregado = false;
  pedido.envioRecogido = false;
  pedido.esDevolucionCliente = true;
  pedido.montoDevolucion = montoNum;
  pedido.metodoDevolucion = metodo;
  pedido.metodoPagoEntrega = 'devolucion';
  pedido.montoNequi = metodo === 'nequi' ? -montoNum : 0;
  pedido.montoDaviplata = metodo === 'daviplata' ? -montoNum : 0;
  pedido.montoEfectivo = metodo === 'efectivo' ? -montoNum : 0;
  pedido.dioCambio = false;
  pedido.cambioMetodo = '';
  pedido.montoCambio = 0;
  pedido.ajusteVueltasDigitales = false;
  limpiarEntregaPorteriaEnPedido(pedido);

  pedido.entregado = true;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  sellarFechaOperacionPedido(pedido);

  const mensaje = construirMensajeDevolucionTienda(pedido);
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();

  const numeroAdmin = avisarSiFaltaTelefonoTienda(pedido);
  void copiarTextoAlPortapapeles(
    mensaje,
    'Mensaje copiado. Pégalo en el chat y adjunta la foto de la devolución.'
  );
  if (numeroAdmin) abrirWhatsAppChat(numeroAdmin);

  void persistirHistorialTrasCierrePedido(pedido);
  window.setTimeout(() => {
    notificarSiguientePedido(pedido);
  }, 700);
}

async function registrarEntregaConPago(index, pedidoId, datosPago) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  if (!pedido) return;

  const datosAjustados = aplicarAjusteVueltasDigitalesSobreMontos(datosPago);

  pedido.noEntregado = false;
  pedido.envioRecogido = false;
  pedido.metodoPagoEntrega = datosAjustados.metodo;
  pedido.montoNequi = Number(datosAjustados.montoNequi || 0);
  pedido.montoDaviplata = Number(datosAjustados.montoDaviplata || 0);
  pedido.montoEfectivo = Number(datosAjustados.montoEfectivo || 0);
  pedido.dioCambio = !!datosAjustados.dioCambio;
  pedido.cambioMetodo = datosAjustados.dioCambio ? String(datosAjustados.cambioMetodo || '') : '';
  pedido.montoCambio = datosAjustados.dioCambio ? Number(datosAjustados.montoCambio || 0) : 0;
  pedido.ajusteVueltasDigitales = !!datosAjustados.ajusteVueltasDigitales;

  const esPorteria =
    pagoEntregadoPendiente &&
    pagoEntregadoPendiente.lugarEntrega === 'porteria' &&
    String(pagoEntregadoPendiente.recibidoPor || '').trim() !== '';
  const enviarWhatsAppAdmin = pagoEntregadoPendiente.enviarWhatsAppAdmin !== false;
  const recibidoPorSnap = esPorteria
    ? String(pagoEntregadoPendiente.recibidoPor || '').trim()
    : '';

  // Marcar entregado en local de inmediato (el historial va en segundo plano).
  pedido.entregado = true;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  sellarFechaOperacionPedido(pedido);

  if (esPorteria) {
    const mensaje = construirMensajeEntregaRegistrada({
      ...pedido,
      lugarEntregaFinal: 'porteria',
      porteriaRecibidoPor: recibidoPorSnap,
    }, true);
    guardarEntregaPorteriaEnPedido(pedido, mensaje, recibidoPorSnap);
    pagoEntregadoPendiente = {
      index: null,
      pedidoId: null,
      enviarWhatsAppAdmin: true,
      lugarEntrega: null,
      recibidoPor: '',
      datosPagoPendientes: null,
      cambioMetodo: '',
    };
    guardarPedidos();
    renderPedidos();
    actualizarMarcadores();
    void persistirHistorialTrasCierrePedido(pedido);
    iniciarFlujoPostCierrePedido({
      pedidoId,
      tiendaId: idTiendaPedido(pedido),
      tipo: 'porteria',
      mensajeTienda: mensaje,
      enviarWhatsAppAdmin,
    });
    return;
  }

  limpiarEntregaPorteriaEnPedido(pedido);
  const mensaje = construirMensajeEntregaRegistrada(pedido, true);
  pagoEntregadoPendiente = {
    index: null,
    pedidoId: null,
    enviarWhatsAppAdmin: true,
    lugarEntrega: null,
    recibidoPor: '',
    datosPagoPendientes: null,
    cambioMetodo: '',
  };
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();

  // Copiar texto y abrir chat vacío (sin mensaje precargado) para pegar y adjuntar foto.
  if (enviarWhatsAppAdmin) {
    const numeroAdmin = avisarSiFaltaTelefonoTienda(pedido);
    void copiarTextoAlPortapapeles(
      mensaje,
      'Mensaje copiado. Pégalo en el chat y adjunta la foto de entrega.'
    );
    if (numeroAdmin) abrirWhatsAppChat(numeroAdmin);
  }

  void persistirHistorialTrasCierrePedido(pedido);
  // Diferir el modal del siguiente pedido para no cancelar la apertura de WhatsApp en móvil.
  window.setTimeout(() => {
  notificarSiguientePedido(pedido);
  }, 700);
}

/** Tras elegir método de pago: preguntar por cambio (salvo casos que no aplican). */
function continuarTrasElegirMetodoPago(indexFinal, pedidoId, datosPago) {
  const metodo = String(datosPago?.metodo || '');
  if (metodo === 'pagado_tienda' || metodo === 'es_cambio') {
    cerrarModalPagoEntregado();
    registrarEntregaConPago(indexFinal, pedidoId, {
      ...datosPago,
      dioCambio: false,
      cambioMetodo: '',
      montoCambio: 0,
    });
    return;
  }
  pagoEntregadoPendiente.datosPagoPendientes = { ...datosPago };
  pagoEntregadoPendiente.cambioMetodo = '';
  const contenedorMontos = document.getElementById('montosMixtosPago');
  if (contenedorMontos) contenedorMontos.style.display = 'none';
  const inputCambio = document.getElementById('montoCambioEntrega');
  const txtMedio = document.getElementById('medioCambioSeleccionadoTxt');
  if (inputCambio) inputCambio.value = '';
  if (txtMedio) txtMedio.textContent = '';
  mostrarPasoModalPagoEntregado('cambio');
}

function volverAMetodoPagoDesdeCambio() {
  pagoEntregadoPendiente.datosPagoPendientes = null;
  pagoEntregadoPendiente.cambioMetodo = '';
  mostrarPasoModalPagoEntregado('pago');
}

function responderDioCambioEntrega(dioCambio) {
  const base = pagoEntregadoPendiente.datosPagoPendientes;
  if (!base) {
    mostrarAvisoEnApp('Selecciona primero el método de pago.', 'Pago');
    mostrarPasoModalPagoEntregado('pago');
    return;
  }
  const { index, pedidoId } = pagoEntregadoPendiente;
  if (!dioCambio) {
    cerrarModalPagoEntregado();
    void registrarEntregaConPago(index, pedidoId, {
      ...base,
      dioCambio: false,
      cambioMetodo: '',
      montoCambio: 0,
    });
    return;
  }
  pagoEntregadoPendiente.cambioMetodo = '';
  const txtMedio = document.getElementById('medioCambioSeleccionadoTxt');
  const inputCambio = document.getElementById('montoCambioEntrega');
  if (txtMedio) txtMedio.textContent = 'Elige cómo se entregó el cambio.';
  if (inputCambio) inputCambio.value = '';
  mostrarPasoModalPagoEntregado('cambioDetalle');
  if (inputCambio) {
    vincularFormateoMilesInput(inputCambio);
    setTimeout(() => inputCambio.focus(), 40);
  }
}

function seleccionarMedioCambioEntrega(medio) {
  const m = String(medio || '');
  if (!['efectivo', 'nequi', 'daviplata'].includes(m)) return;
  pagoEntregadoPendiente.cambioMetodo = m;
  const txtMedio = document.getElementById('medioCambioSeleccionadoTxt');
  if (txtMedio) txtMedio.textContent = `Medio seleccionado: ${textoMedioCambioEntrega(m)}`;
  const inputCambio = document.getElementById('montoCambioEntrega');
  if (inputCambio) setTimeout(() => inputCambio.focus(), 40);
}

function confirmarCambioEntrega() {
  const base = pagoEntregadoPendiente.datosPagoPendientes;
  if (!base) {
    mostrarAvisoEnApp('Selecciona primero el método de pago.', 'Pago');
    mostrarPasoModalPagoEntregado('pago');
    return;
  }
  const medio = String(pagoEntregadoPendiente.cambioMetodo || '');
  if (!['efectivo', 'nequi', 'daviplata'].includes(medio)) {
    mostrarAvisoEnApp('Elige si el cambio fue en efectivo, Nequi o Daviplata.', 'Cambio');
    return;
  }
  const inputCambio = document.getElementById('montoCambioEntrega');
  const monto = parseMontoEntero(inputCambio?.value);
  if (monto <= 0) {
    mostrarAvisoEnApp('Indica de cuánto fue el cambio.', 'Cambio');
    if (inputCambio) inputCambio.focus();
    return;
  }
  const { index, pedidoId } = pagoEntregadoPendiente;
  cerrarModalPagoEntregado();
  void registrarEntregaConPago(index, pedidoId, {
    ...base,
    dioCambio: true,
    cambioMetodo: medio,
    montoCambio: monto,
  });
}

function seleccionarMetodoPagoEntregado(metodo) {
  const { index, pedidoId } = pagoEntregadoPendiente;
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  if (!pedido) return;

  const totalPedido = parseMontoEntero(pedido.valor);
  const contenedorMontos = document.getElementById('montosMixtosPago');
  const inputDigital = document.getElementById('montoDigitalPago');
  const inputEfectivo = document.getElementById('montoEfectivoPago');

  if (metodo === 'nequi_efectivo' || metodo === 'daviplata_efectivo') {
    if (!contenedorMontos || !inputDigital || !inputEfectivo) return;
    contenedorMontos.style.display = 'block';
    inputDigital.placeholder = metodo === 'nequi_efectivo' ? 'Monto pagado por Nequi' : 'Monto pagado por Daviplata';
    inputEfectivo.placeholder = 'Monto pagado en efectivo';
    inputDigital.value = '';
    inputEfectivo.value = '';
    inputDigital.dataset.metodoMixto = metodo;
    inputDigital.dataset.totalPedido = String(totalPedido);
    return;
  }

  const datosPago = {
    metodo,
    montoNequi: metodo === 'nequi' ? totalPedido : 0,
    montoDaviplata: metodo === 'daviplata' ? totalPedido : 0,
    montoEfectivo: metodo === 'efectivo' ? totalPedido : 0
  };
  continuarTrasElegirMetodoPago(indexFinal, pedidoId, datosPago);
}

function confirmarMontosMixtosPago() {
  const { index, pedidoId } = pagoEntregadoPendiente;
  const inputDigital = document.getElementById('montoDigitalPago');
  const inputEfectivo = document.getElementById('montoEfectivoPago');
  if (!inputDigital || !inputEfectivo) return;

  const metodo = inputDigital.dataset.metodoMixto || '';
  const totalPedido = parseInt(inputDigital.dataset.totalPedido || '0', 10);
  const montoDigital = parseMontoEntero(inputDigital.value);
  const montoEfectivo = parseMontoEntero(inputEfectivo.value);

  if (!(metodo === 'nequi_efectivo' || metodo === 'daviplata_efectivo')) {
    mostrarToast('Selecciona un método de pago mixto válido.', 'warning');
    return;
  }
  if (montoDigital <= 0 || montoEfectivo <= 0) {
    mostrarToast('Debes ingresar ambos montos para registrar el pago mixto.', 'warning');
    return;
  }
  if (montoDigital + montoEfectivo !== totalPedido) {
    mostrarToast(
      `La suma de montos debe ser igual al valor del pedido ($${totalPedido.toLocaleString('es-CO')}).`,
      'warning',
      7000
    );
    return;
  }

  const datosPago = {
    metodo,
    montoNequi: metodo === 'nequi_efectivo' ? montoDigital : 0,
    montoDaviplata: metodo === 'daviplata_efectivo' ? montoDigital : 0,
    montoEfectivo
  };
  continuarTrasElegirMetodoPago(index, pedidoId, datosPago);
}

let noEntregadoPendiente = { index: null, pedidoId: null, enUbicacion: null };

function mostrarPasoModalNoEntregado(paso) {
  const contUbicacion = document.getElementById('pasoNoEntregadoUbicacion');
  const contMotivo = document.getElementById('pasoNoEntregadoMotivo');
  if (contUbicacion) contUbicacion.style.display = paso === 'ubicacion' ? 'block' : 'none';
  if (contMotivo) contMotivo.style.display = paso === 'motivo' ? 'block' : 'none';
}

function asegurarModalNoEntregado() {
  let modal = document.getElementById('modalNoEntregado');
  if (modal && document.getElementById('pasoNoEntregadoMotivo')) return modal;
  if (modal) modal.remove();

  modal = document.createElement('div');
  modal.id = 'modalNoEntregado';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card modal-no-entregado-card--con-cerrar-x">
      <button type="button" class="modal-no-entregado-close-x" onclick="cerrarModalNoEntregado()" aria-label="Cerrar">
        ${uiIcon('x')}
      </button>
      <h3>No entregado</h3>
      <div id="pasoNoEntregadoUbicacion" style="display:block;">
      <p>Indica si estuviste en el punto de entrega (afecta el pago de $12.000 al delivery):</p>
      <div class="modal-no-entregado-actions">
        <button class="btn-warning" onclick="confirmarNoEntregado(true)">Estoy en el punto de entrega</button>
        <button class="btn-info" onclick="confirmarNoEntregado(false)">No fui al punto de entrega</button>
      </div>
      </div>
      <div id="pasoNoEntregadoMotivo" style="display:none;">
        <p id="noEntregadoUbicacionResumen" class="config-notificacion-ayuda"></p>
        <label for="noEntregadoMotivo" class="qr-pedidos-label">Motivo por el que no se entregó</label>
        <textarea id="noEntregadoMotivo" class="qr-pedidos-textarea" rows="4" spellcheck="true" placeholder="Ej: El cliente no respondió, no había quien recibiera, dirección incorrecta…"></textarea>
        <div class="modal-no-entregado-actions">
          <button class="btn-primary" onclick="confirmarMotivoNoEntregado()">Enviar a la tienda</button>
          <button class="btn-warning" onclick="mostrarPasoModalNoEntregado('ubicacion')">Atrás</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function mostrarOpcionesNoEntregado(index, pedidoId) {
  noEntregadoPendiente = { index, pedidoId, enUbicacion: null };
  const modal = asegurarModalNoEntregado();
  mostrarPasoModalNoEntregado('ubicacion');
  const ta = document.getElementById('noEntregadoMotivo');
  if (ta) ta.value = '';
  modal.style.display = 'flex';
}

function cerrarModalNoEntregado() {
  const modal = document.getElementById('modalNoEntregado');
  if (!modal) return;
  modal.style.display = 'none';
  mostrarPasoModalNoEntregado('ubicacion');
  noEntregadoPendiente = { index: null, pedidoId: null, enUbicacion: null };
}

function confirmarNoEntregado(enUbicacion) {
  noEntregadoPendiente.enUbicacion = !!enUbicacion;
  const resumen = document.getElementById('noEntregadoUbicacionResumen');
  if (resumen) {
    resumen.textContent = enUbicacion
      ? 'Indicaste que estuviste en el punto de entrega.'
      : 'Indicaste que no fuiste al punto de entrega.';
  }
  mostrarPasoModalNoEntregado('motivo');
  const ta = document.getElementById('noEntregadoMotivo');
  if (ta) {
    ta.value = '';
    ta.focus();
  }
}

function confirmarMotivoNoEntregado() {
  const { index, pedidoId, enUbicacion } = noEntregadoPendiente;
  const ta = document.getElementById('noEntregadoMotivo');
  const motivo = ta ? String(ta.value || '').trim() : '';
  if (!motivo) {
    mostrarToast('Escribe el motivo por el que no se entregó el pedido.', 'warning');
    if (ta) ta.focus();
    return;
  }
  cerrarModalNoEntregado();
  procesarFotoNoEntregado(index, pedidoId, enUbicacion, motivo);
}

function fotoNoEntregado(index, pedidoId) {
  mostrarOpcionesNoEntregado(index, pedidoId);
}

async function procesarFotoNoEntregado(index, pedidoId, enUbicacion, motivo) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  if (!pedido) return;

  const mensajeTienda = construirMensajeNoEntregadoTienda(pedido, pedidoId, enUbicacion, motivo);
  guardarNoEntregadoNotificacionEnPedido(pedido, mensajeTienda, motivo, enUbicacion);

  pedido.entregado = true;
  pedido.enCurso = false;
  pedido.llegoDestino = false;
  pedido.posicionPendiente = null;
  pedido.noEntregado = true;
  sellarFechaOperacionPedido(pedido);
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  await persistirHistorialTrasCierrePedido(pedido);

  iniciarFlujoPostCierrePedido({
    pedidoId,
    tiendaId: idTiendaPedido(pedido),
    tipo: 'no_entregado',
    mensajeTienda,
    enviarWhatsAppAdmin: true,
  });
}

// --- Enrutamiento ---

function getUbicacionPedido(index, pedidoId) {
  const pedido = pedidos[index];
  if (!pedido) return null;
  let lat = null, lng = null;
  if (pedido.coords && Number.isFinite(pedido.coords.lat) && Number.isFinite(pedido.coords.lng)) {
    lat = pedido.coords.lat;
    lng = pedido.coords.lng;
  }
  const claveMarcador = esSesionMensajero() ? idAlmacenPedido(pedido) : Number(pedidoId);
  const marcadorPedido = marcadores.find(
    (m) => Number(m.storageId || m.pedidoId) === Number(claveMarcador) || Number(m.pedidoId) === Number(pedidoId)
  );
  if ((lat == null || lng == null) && marcadorPedido && marcadorPedido.latReal != null) {
    lat = marcadorPedido.latReal;
    lng = marcadorPedido.lngReal;
  }
  if ((lat == null || lng == null) && marcadorPedido && marcadorPedido.marker) {
    const pos = marcadorPedido.marker.getLatLng();
    lat = pos.lat;
    lng = pos.lng;
  }
  if ((lat == null || lng == null) && pedido.mapUrl) {
    const match = pedido.mapUrl.match(/@(-?\d+\.?\d*),(-?\d+\.?\d*)/);
    if (match) { lat = parseFloat(match[1]); lng = parseFloat(match[2]); }
  }
  if (lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  if (pedido.direccion) return { direccion: pedido.direccion };
  return null;
}

function obtenerPedidoPorId(pedidoId, indexSugerido, tiendaId) {
  const tidExplicita = tiendaId != null && String(tiendaId).trim() !== '';
  const tid = tidExplicita
    ? String(tiendaId)
    : esSesionMensajero()
      ? ''
      : String(tiendaActivaId || TIENDA_DEFAULT_ID);
  const ixSug = Number(indexSugerido);
  if (Number.isInteger(ixSug) && ixSug >= 0) {
    const sugerido = pedidos[ixSug];
    const n = Number(pedidoId);
    const mismoPedido =
      sugerido && (Number(sugerido.id) === n || idAlmacenPedido(sugerido) === n);
    if (mismoPedido && (!tid || idTiendaPedido(sugerido) === tid)) {
      return { pedido: sugerido, indexActual: ixSug };
    }
  }
  if (!tid && esSesionMensajero()) {
    const indexActual = indicePedidoVista(pedidoId);
    if (indexActual >= 0) return { pedido: pedidos[indexActual], indexActual };
    return { pedido: null, indexActual: -1 };
  }
  const indexActual = indicePedidoEnTienda(pedidoId, tid || tiendaActivaId);
  if (indexActual >= 0) return { pedido: pedidos[indexActual], indexActual };
  return { pedido: null, indexActual: -1 };
}

const ENRUTAR_TRAS_NOTIF_MAX_MS = 12 * 60 * 1000;

function leerPendienteEnrutarTrasNotif() {
  let pend = enrutarTrasNotificacionPendiente;
  if (!pend) {
    try {
      const raw = sessionStorage.getItem('deliveryEnrutarTrasNotif_v1');
      if (raw) pend = JSON.parse(raw);
    } catch (_e) {
      pend = null;
    }
  }
  if (!pend || pend.pedidoId == null) return null;
  const at = Number(pend.at) || 0;
  if (!at || Date.now() - at > ENRUTAR_TRAS_NOTIF_MAX_MS) return null;
  return pend;
}

function pedidoEsperaEnrutarTrasNotificar(pedidoId, tiendaId) {
  const pend = leerPendienteEnrutarTrasNotif();
  if (!pend || Number(pend.pedidoId) !== Number(pedidoId)) return false;
  if (pend.tiendaId) {
    return String(pend.tiendaId) === String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID);
  }
  return true;
}

function alinearNotificacionSiSiguePendiente(pedido) {
  if (!pedido || pedido.cancelado || pedido.entregado) return pedido;
  if (pedido.enCurso || pedido.notificadoEnCamino) return pedido;
  if (
    pedidoEsperaEnrutarTrasNotificar(pedido.id, idTiendaPedido(pedido)) ||
    pedidoEsperaSegundoTelTrasNotificar(pedido.id, idTiendaPedido(pedido))
  ) {
    pedido.notificadoEnCamino = true;
    return pedido;
  }
  return pedido;
}

function obtenerEtapaPedidoUI(pedido) {
  if (pedido.cancelado) return 'cancelado';
  if (pedido.entregado) return 'finalizado';
  if (pedido.enCurso) {
  if (!pedido.llegoDestino) return 'enRuta';
  return 'enDestino';
  }
  if (pedidoSinTelefonoParaNotificar(pedido)) return 'enrutar';
  return 'notificar';
}

function abrirNavegacionConSelector(index, pedidoId) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal) return;

  const u = getUbicacionPedido(indexFinal, pedidoId);
  if (!u) {
    mostrarToast('No hay ubicación disponible para este pedido.', 'warning');
    return;
  }
  confirmarPasoAEnRuta(pedidoFinal, () => abrirNavegacionConSelectorConfirmado(indexFinal, pedidoId));
}

function abrirNavegacionConSelectorConfirmado(indexFinal, pedidoId) {
  const pedidoFinal = pedidos[indexFinal];
  if (!pedidoFinal) return;
  const u = getUbicacionPedido(indexFinal, pedidoId);
  if (!u) {
    mostrarToast('No hay ubicación disponible para este pedido.', 'warning');
    return;
  }
  marcarEnCurso(indexFinal);

  // En móvil: usar "geo:" para que el sistema muestre apps instaladas compatibles (chooser nativo).
  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  if (isAndroid) {
    if (u.lat != null && u.lng != null) {
      const etiqueta = encodeURIComponent(`Pedido ${pedidoId}`);
      window.location.href = `geo:${u.lat},${u.lng}?q=${u.lat},${u.lng}(${etiqueta})`;
    } else {
      const destino = encodeURIComponent(u.direccion || '');
      window.location.href = `geo:0,0?q=${destino}`;
    }
    return;
  }

  // En iOS no existe un "chooser" universal consistente; usamos enlace web (puede sugerir abrir en app).
  if (isIOS) {
    if (u.lat != null && u.lng != null) {
      window.location.href = `https://www.google.com/maps/dir/?api=1&destination=${u.lat},${u.lng}&travelmode=driving`;
    } else {
      const destino = encodeURIComponent(u.direccion || '');
      window.location.href = `https://www.google.com/maps/dir/?api=1&destination=${destino}&travelmode=driving`;
    }
    return;
  }

  // Desktop fallback.
  if (u.lat != null && u.lng != null) {
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${u.lat},${u.lng}&travelmode=driving`, '_blank');
  } else {
    const destino = encodeURIComponent(u.direccion || '');
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${destino}&travelmode=driving`, '_blank');
  }
}

function enrutarConApps(index, pedidoId) {
  manejarNavegacionConNotificacion(index, pedidoId, 'apps');
}

function abrirNavegacion(tipo, index, pedidoId) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal) return;

  const u = getUbicacionPedido(indexFinal, pedidoId);
  if (!u) {
    mostrarToast('No hay ubicación disponible para este pedido.', 'warning');
    return;
  }

  if (tipo === 'apps') {
    abrirNavegacionConSelector(indexFinal, pedidoId);
    return;
  }

  confirmarPasoAEnRuta(pedidoFinal, () => abrirNavegacionConfirmada(tipo, indexFinal, pedidoId));
}

function abrirNavegacionConfirmada(tipo, indexFinal, pedidoId) {
  const pedidoFinal = pedidos[indexFinal];
  if (!pedidoFinal) return;
  const u = getUbicacionPedido(indexFinal, pedidoId);
  if (!u) {
    mostrarToast('No hay ubicación disponible para este pedido.', 'warning');
    return;
  }
  marcarEnCurso(indexFinal);

  if (tipo === 'waze') {
    if (u.lat != null && u.lng != null) {
      window.open(`https://waze.com/ul?ll=${u.lat},${u.lng}&navigate=yes`, '_blank');
    } else {
      const q = encodeURIComponent(u.direccion);
      window.open(`https://waze.com/ul?q=${q}&navigate=yes`, '_blank');
    }
    return;
  }

  if (u.lat != null && u.lng != null) {
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${u.lat},${u.lng}&travelmode=driving`, '_blank');
  } else {
    const destino = encodeURIComponent(u.direccion);
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${destino}&travelmode=driving`, '_blank');
  }
}

function manejarNavegacionConNotificacion(index, pedidoId, tipoNavegacion) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  if (!pedido) return;
  if (
    !pedido.notificadoEnCamino &&
    !pedidoEsperaEnrutarTrasNotificar(pedidoId, idTiendaPedido(pedido)) &&
    !pedidoSinTelefonoParaNotificar(pedido)
  ) {
    void notificarEnCamino(indexFinal, pedidoId, {
      abrirEnrutarDespues: true,
      directoWhatsApp: true,
      forzarReenvio: true
    });
    return;
  }
  abrirNavegacion(tipoNavegacion, indexFinal, pedidoId);
}

function enrutarConMaps(index, pedidoId) {
  manejarNavegacionConNotificacion(index, pedidoId, 'maps');
}

function enrutarConWaze(index, pedidoId) {
  manejarNavegacionConNotificacion(index, pedidoId, 'waze');
}

function marcarLlegueDestino(index, pedidoId) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal || pedidoFinal.entregado || pedidoFinal.cancelado || !pedidoFinal.enCurso) return;
  pedidoFinal.llegoDestino = true;
  guardarPedidos();
  renderPedidos();
}

let finalizacionPendiente = { index: null, pedidoId: null };

function asegurarModalFinalizacionEntrega() {
  let modal = document.getElementById('modalFinalizacionEntrega');
  if (modal && document.getElementById('btnFotoDevolucion')) return modal;
  if (modal) modal.remove();

  modal = document.createElement('div');
  modal.id = 'modalFinalizacionEntrega';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card">
      <h3>Finalizar entrega</h3>
      <p>Selecciona cómo quieres finalizar este pedido:</p>
      <div class="modal-no-entregado-actions">
        <button class="btn-camera" onclick="finalizarEntregaConResultado('foto_entrega')">Foto de entrega</button>
        <button id="btnFotoDevolucion" class="btn-camera" onclick="finalizarEntregaConResultado('foto_devolucion')">Foto devolución</button>
        <button class="btn-warning" onclick="finalizarEntregaConResultado('foto_no_entregado')">Foto no entregado</button>
        <button class="btn-info" onclick="finalizarEntregaConResultado('sin_foto')">Sin foto</button>
      </div>
      <button class="modal-no-entregado-close" onclick="cerrarModalFinalizacionEntrega()">Cerrar</button>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function mostrarOpcionesFinalizarEntrega(index, pedidoId, opts = {}) {
  if (mensajeroPuedeModificarValorPedido() && !opts.yaConfirmoValor) {
    mostrarConfirmacionValorPedido(index, pedidoId);
    return;
  }
  finalizacionPendiente = { index, pedidoId };
  const modal = asegurarModalFinalizacionEntrega();
  modal.style.display = 'flex';
}

function mostrarConfirmacionValorPedido(index, pedidoId) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal) return;
  const valorNum = obtenerValorAReclamarPedido(pedidoFinal);
  const valorTxt = Number(valorNum || 0).toLocaleString('es-CO');
  mostrarModalDecision({
    titulo: 'Confirmar valor del pedido',
    texto: `Pedido #${pedidoFinal.id}\nValor a cobrar: $${valorTxt}\n\n¿El valor es correcto?`,
    textoConfirmar: 'Sí, es correcto',
    claseConfirmar: 'btn-success',
    textoSecundario: 'No, modificar',
    claseSecundario: 'btn-warning',
    mostrarSecundario: true,
    textoCancelar: 'Cancelar',
    onConfirmar: () => {
      if (!pedidoFinal.valorModificado) pedidoFinal.valorModificado = false;
      guardarPedidos();
      mostrarOpcionesFinalizarEntrega(indexFinal, pedidoFinal.id, { yaConfirmoValor: true });
    },
    onSecundario: () => {
      mostrarModalEditarValorMensajero(indexFinal, pedidoFinal.id);
    },
  });
}

function asegurarModalEditarValorMensajero() {
  let modal = document.getElementById('modalEditarValorMensajero');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'modalEditarValorMensajero';
  modal.className = 'modal-no-entregado-backdrop';
  modal.innerHTML = `
    <div class="modal-no-entregado-card modal-editar-valor-mensajero-card">
      <h3>Modificar valor del pedido</h3>
      <p class="modal-editar-pedido-ayuda" id="modalEditarValorMensajeroAyuda">Indica el valor correcto a cobrar.</p>
      <label class="modal-editar-pedido-label" for="inputEditarValorMensajero">Nuevo valor</label>
      <input type="text" id="inputEditarValorMensajero" class="modal-editar-pedido-input" inputmode="numeric" autocomplete="off" placeholder="Ej: 120.000">
      <p id="modalEditarValorMensajeroError" class="auth-form-error" role="alert" style="display:none;"></p>
      <div class="modal-no-entregado-actions">
        <button type="button" class="btn-primary" id="btnGuardarValorMensajero">Guardar y continuar</button>
        <button type="button" class="btn-info" id="btnCancelarValorMensajero">Cancelar</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const input = modal.querySelector('#inputEditarValorMensajero');
  if (input) {
    input.addEventListener('input', () => aplicarFormatoMilesEnInput(input));
  }
  modal.querySelector('#btnGuardarValorMensajero')?.addEventListener('click', () => {
    void confirmarEdicionValorMensajero();
  });
  modal.querySelector('#btnCancelarValorMensajero')?.addEventListener('click', () => {
    cerrarModalEditarValorMensajero();
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) cerrarModalEditarValorMensajero();
  });
  return modal;
}

let edicionValorMensajeroPendiente = { index: null, pedidoId: null };

function cerrarModalEditarValorMensajero() {
  const modal = document.getElementById('modalEditarValorMensajero');
  if (modal) modal.style.display = 'none';
  edicionValorMensajeroPendiente = { index: null, pedidoId: null };
}

function mostrarModalEditarValorMensajero(index, pedidoId) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal) return;
  edicionValorMensajeroPendiente = { index: indexFinal, pedidoId: pedidoFinal.id };
  const modal = asegurarModalEditarValorMensajero();
  const ayuda = document.getElementById('modalEditarValorMensajeroAyuda');
  const input = document.getElementById('inputEditarValorMensajero');
  const err = document.getElementById('modalEditarValorMensajeroError');
  if (ayuda) {
    ayuda.textContent = `Pedido #${pedidoFinal.id}. Valor actual: $${Number(
      obtenerValorAReclamarPedido(pedidoFinal) || 0
    ).toLocaleString('es-CO')}.`;
  }
  if (err) {
    err.style.display = 'none';
    err.textContent = '';
  }
  if (input) {
    const digitos = String(pedidoFinal.valor || '').replace(/\D/g, '');
    input.value = digitos ? parseInt(digitos, 10).toLocaleString('es-CO') : '';
    setTimeout(() => input.focus(), 50);
  }
  modal.style.display = 'flex';
}

function confirmarEdicionValorMensajero() {
  const { index, pedidoId } = edicionValorMensajeroPendiente;
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal) {
    cerrarModalEditarValorMensajero();
    return;
  }
  const input = document.getElementById('inputEditarValorMensajero');
  const err = document.getElementById('modalEditarValorMensajeroError');
  const digitos = String(input?.value || '').replace(/\D/g, '');
  if (!digitos) {
    if (err) {
      err.textContent = 'Indica el valor correcto (solo números).';
      err.style.display = 'block';
    }
    return;
  }
  const valorAnteriorDigitos = String(pedidoFinal.valor || '').replace(/\D/g, '') || '0';
  if (pedidoFinal.valorOriginal == null || String(pedidoFinal.valorOriginal).trim() === '') {
    pedidoFinal.valorOriginal = valorAnteriorDigitos;
  }
  pedidoFinal.valor = digitos;
  const originalDigitos = String(pedidoFinal.valorOriginal || '').replace(/\D/g, '') || '0';
  pedidoFinal.valorModificado = originalDigitos !== digitos;
  guardarPedidos();
  cerrarModalEditarValorMensajero();
  mostrarToast(
    pedidoFinal.valorModificado
      ? `Valor actualizado a $${parseInt(digitos, 10).toLocaleString('es-CO')}`
      : 'El valor quedó igual al original',
    'success'
  );
  mostrarOpcionesFinalizarEntrega(indexFinal, pedidoFinal.id, { yaConfirmoValor: true });
}

function cerrarModalFinalizacionEntrega() {
  const modal = document.getElementById('modalFinalizacionEntrega');
  if (!modal) return;
  modal.style.display = 'none';
}

function pedidoCerradoParaSiguiente(excluir) {
  if (!excluir) return null;
  if (typeof excluir === 'object') return excluir;
  const hallado = obtenerPedidoPorId(excluir, null);
  return hallado && hallado.pedido ? hallado.pedido : null;
}

function mismoPedidoOperacion(a, b) {
  if (!a || !b) return false;
  const sidA = idAlmacenPedido(a);
  const sidB = idAlmacenPedido(b);
  if (sidA && sidB) return sidA === sidB;
  return clavePedido(a) === clavePedido(b);
}

function obtenerSiguientePedidoActivo(excluir) {
  const cerrado = pedidoCerradoParaSiguiente(excluir);
  return pedidosVistaOperacion().find((p) =>
    p &&
    !p.cancelado &&
    !p.entregado &&
    !p.enCurso &&
    !mismoPedidoOperacion(p, cerrado)
  ) || null;
}

function idAccionPedido(pedido) {
  if (!pedido) return 0;
  return esSesionMensajero() ? idAlmacenPedido(pedido) : Number(pedido.id);
}

function notificarSiguientePedido(excluir) {
  const siguiente = obtenerSiguientePedidoActivo(excluir);
  if (!siguiente) return;
  const indexSiguiente = pedidos.indexOf(siguiente);
  if (indexSiguiente < 0) return;
  const idAccion = idAccionPedido(siguiente);
  const nombreTienda = esSesionMensajero() ? nombreTiendaDePedido(siguiente) : '';
  const textoPedido = nombreTienda
    ? `Tu siguiente pedido a entregar es el ${siguiente.id} de ${nombreTienda}.`
    : `Tu siguiente pedido a entregar es el ${siguiente.id}.`;

  mostrarModalDecision({
    titulo: 'Siguiente entrega',
    texto: textoPedido,
    textoConfirmar: pedidoSinTelefonoParaNotificar(siguiente) ? 'Enrutar' : 'Notificar al cliente',
    claseConfirmar: pedidoSinTelefonoParaNotificar(siguiente) ? 'btn-route' : 'btn-notify',
    mostrarSecundario: false,
    textoCancelar: 'Cerrar',
    onConfirmar: () => {
      if (pedidoSinTelefonoParaNotificar(siguiente)) {
        enrutarConApps(indexSiguiente, idAccion);
        return;
      }
      void notificarEnCamino(indexSiguiente, idAccion, {
        abrirEnrutarDespues: true,
        directoWhatsApp: true,
        forzarReenvio: true,
        omitirAvisoYaNotificado: true
      });
    },
    onCancelar: () => {}
  });
}

function finalizarEntregaConResultado(tipoFinalizacion) {
  const { index, pedidoId } = finalizacionPendiente;
  cerrarModalFinalizacionEntrega();
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal) return;

  if (tipoFinalizacion === 'foto_entrega') {
    fotoEntregado(indexFinal, pedidoId);
    return;
  }

  if (tipoFinalizacion === 'sin_foto') {
    pagoEntregadoPendiente = {
      index: indexFinal,
      pedidoId,
      enviarWhatsAppAdmin: false,
      lugarEntrega: null,
      recibidoPor: '',
      datosPagoPendientes: null,
      cambioMetodo: '',
    };
    const modalPago = asegurarModalPagoEntregado();
    mostrarPasoModalPagoEntregado('lugar');
    modalPago.style.display = 'flex';
    return;
  }

  if (tipoFinalizacion === 'foto_no_entregado') {
    noEntregadoPendiente = { index: indexFinal, pedidoId };
    mostrarOpcionesNoEntregado(indexFinal, pedidoId);
    return;
  }

  if (tipoFinalizacion === 'foto_devolucion') {
    mostrarModalDevolucionCliente(indexFinal, pedidoId);
  }
}

// --- Notificar en camino ---

function abrirWhatsAppNotificarEnCamino(tel, mensaje) {
  const limpio = String(tel || '').replace(/\D/g, '');
  if (!limpio) return;
  const wa = limpio.startsWith('57') ? limpio : `57${limpio}`;
  abrirWhatsAppConTexto(wa, mensaje);
}

const ENRUTAR_TRAS_NOTIF_SS_KEY = 'deliveryEnrutarTrasNotif_v1';
const NOTIF_CAMINO_IDS_SS_KEY = 'deliveryNotifEnCaminoIds_v1';

function idsNotificadosEnCaminoSesion() {
  try {
    const raw = sessionStorage.getItem(NOTIF_CAMINO_IDS_SS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(String).filter(Boolean) : []);
  } catch (_e) {
    return new Set();
  }
}

function marcarPedidoNotificadoEnSesion(pedidoOId) {
  const clave = pedidoOId && typeof pedidoOId === 'object'
    ? clavePedido(pedidoOId)
    : `${tiendaActivaId || TIENDA_DEFAULT_ID}::${Number(pedidoOId)}`;
  if (!clave) return;
  const ids = idsNotificadosEnCaminoSesion();
  ids.add(clave);
  try {
    sessionStorage.setItem(NOTIF_CAMINO_IDS_SS_KEY, JSON.stringify([...ids]));
  } catch (_e) {}
}

function programarEnrutarTrasNotificacion(indexFinal, pedidoId) {
  const pedido = pedidos[indexFinal];
  enrutarTrasNotificacionPendiente = {
    indexFinal,
    pedidoId,
    tiendaId: pedido ? idTiendaPedido(pedido) : String(tiendaActivaId || TIENDA_DEFAULT_ID),
    at: Date.now(),
  };
  try {
    sessionStorage.setItem(
      ENRUTAR_TRAS_NOTIF_SS_KEY,
      JSON.stringify(enrutarTrasNotificacionPendiente)
    );
  } catch (_e) {}
}

const SEGUNDO_TEL_TRAS_NOTIF_SS_KEY = 'deliverySegundoTelTrasNotif_v1';

function programarSegundoTelefonoTrasNotificacion(indexFinal, pedidoId) {
  const pedido = pedidos[indexFinal];
  segundoTelTrasNotificacionPendiente = {
    indexFinal,
    pedidoId,
    tiendaId: pedido ? idTiendaPedido(pedido) : String(tiendaActivaId || TIENDA_DEFAULT_ID),
    at: Date.now(),
  };
  try {
    sessionStorage.setItem(
      SEGUNDO_TEL_TRAS_NOTIF_SS_KEY,
      JSON.stringify(segundoTelTrasNotificacionPendiente)
    );
  } catch (_e) {}
}

function limpiarEsperaSegundoTelTrasNotificacion() {
  segundoTelTrasNotificacionPendiente = null;
  try {
    sessionStorage.removeItem(SEGUNDO_TEL_TRAS_NOTIF_SS_KEY);
  } catch (_e) {}
}

function leerPendienteSegundoTelTrasNotif() {
  let pend = segundoTelTrasNotificacionPendiente;
  if (!pend) {
    try {
      const raw = sessionStorage.getItem(SEGUNDO_TEL_TRAS_NOTIF_SS_KEY);
      if (raw) pend = JSON.parse(raw);
    } catch (_e) {
      pend = null;
    }
  }
  if (!pend || pend.pedidoId == null) return null;
  const at = Number(pend.at) || 0;
  if (!at || Date.now() - at > ENRUTAR_TRAS_NOTIF_MAX_MS) return null;
  return pend;
}

function pedidoEsperaSegundoTelTrasNotificar(pedidoId, tiendaId) {
  const pend = leerPendienteSegundoTelTrasNotif();
  if (!pend || Number(pend.pedidoId) !== Number(pedidoId)) return false;
  if (pend.tiendaId) {
    return String(pend.tiendaId) === String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID);
  }
  return true;
}

function ofrecerSegundoTelefonoTrasNotificacionSiPendiente() {
  if (flujoPostCierrePedido) return false;
  if (hayModalDecisionVisible()) return false;
  const pend = leerPendienteSegundoTelTrasNotif();
  if (!pend) {
    if (segundoTelTrasNotificacionPendiente) limpiarEsperaSegundoTelTrasNotificacion();
    return false;
  }
  const { pedido, indexActual } = obtenerPedidoPorId(pend.pedidoId, pend.indexFinal, pend.tiendaId);
  if (!pedido || pedido.enCurso || pedido.entregado || pedido.cancelado) {
    limpiarEsperaSegundoTelTrasNotificacion();
    return false;
  }
  const pendientes = obtenerTelefonosPendientesNotificacionEnCamino(pedido);
  if (!pendientes.length) {
    limpiarEsperaSegundoTelTrasNotificacion();
    return false;
  }
  segundoTelTrasNotificacionPendiente = pend;
  const idx = indexActual >= 0 ? indexActual : Number(pend.indexFinal) || 0;
  const otro = pendientes[0];
  const mensaje = construirMensajeNotificarEnCamino(pedido);
    mostrarModalDecision({
    titulo: 'Notificar al segundo número',
    texto: `El pedido #${pedido.id} tiene otro celular: ${otro}.\nSe enviará la misma notificación.`,
    textoConfirmar: 'Notificar',
      claseConfirmar: 'btn-notify',
      mostrarSecundario: false,
      textoCancelar: 'Cerrar',
    onConfirmar: () => {
      persistirNotificacionEnCaminoAntesDeWhatsApp(pedido, otro);
      limpiarEsperaSegundoTelTrasNotificacion();
      programarEnrutarTrasNotificacion(idx, pedido.id);
      abrirWhatsAppNotificarEnCamino(otro, mensaje);
    },
    onCancelar: () => {
      limpiarEsperaSegundoTelTrasNotificacion();
      programarEnrutarTrasNotificacion(idx, pedido.id);
      mostrarModalEnrutarTrasNotificacion(idx, pedido.id, { abrirEnrutarDespues: true });
    }
  });
  return true;
}

function hayModalDecisionVisible() {
  const el = document.getElementById('modalDecision');
  return !!(el && el.style && el.style.display === 'flex');
}

function limpiarEsperaEnrutarTrasNotificacion() {
  enrutarTrasNotificacionPendiente = null;
  try {
    sessionStorage.removeItem(ENRUTAR_TRAS_NOTIF_SS_KEY);
  } catch (_e) {}
}

function mostrarModalEnrutarTrasNotificacion(indexFinal, pedidoId, opciones) {
  if (opciones && opciones.abrirEnrutarDespues === false) return;
  if (!opciones || !opciones.abrirEnrutarDespues) return;
      mostrarModalDecision({
        titulo: 'Enrutar ahora',
        texto: `Pedido #${pedidoId} notificado.\n¿Quieres enrutar ahora?`,
        textoConfirmar: 'Enrutar',
        claseConfirmar: 'btn-route',
        mostrarSecundario: false,
        textoCancelar: 'Cerrar',
    onConfirmar: () => {
      limpiarEsperaEnrutarTrasNotificacion();
      enrutarConApps(indexFinal, pedidoId);
    },
    onCancelar: () => {
      limpiarEsperaEnrutarTrasNotificacion();
      renderPedidos();
    }
  });
}

function persistirNotificacionEnCaminoAntesDeWhatsApp(pedidoFinal, tel) {
  registrarTelefonoNotificadoEnCamino(pedidoFinal, tel);
  completarNotificacionEnCaminoPedido(pedidoFinal);
  if (pedidoFinal && pedidoFinal.id != null) marcarPedidoNotificadoEnSesion(pedidoFinal);
  guardarPedidos();
  renderPedidos();
}

function finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones) {
  completarNotificacionEnCaminoPedido(pedidoFinal);
  guardarPedidos();
  renderPedidos();
  if (opciones && opciones.abrirEnrutarDespues) {
    programarEnrutarTrasNotificacion(indexFinal, pedidoId);
  }
  if (typeof opciones.onSuccess === 'function') opciones.onSuccess();
  mostrarModalEnrutarTrasNotificacion(indexFinal, pedidoId, opciones || {});
}

function ofrecerEnrutarTrasNotificacionSiPendiente() {
  if (flujoPostCierrePedido) return false;
  if (hayModalDecisionVisible()) return false;

  const pend = leerPendienteEnrutarTrasNotif();
  if (!pend) {
    if (enrutarTrasNotificacionPendiente) limpiarEsperaEnrutarTrasNotificacion();
    return false;
  }
  enrutarTrasNotificacionPendiente = pend;

  const { pedido, indexActual } = obtenerPedidoPorId(pend.pedidoId, pend.indexFinal, pend.tiendaId);
  const objetivo = pedido;
  if (!objetivo) return false;
  if (objetivo.enCurso || objetivo.entregado || objetivo.cancelado) {
    limpiarEsperaEnrutarTrasNotificacion();
    return false;
  }
  if (!objetivo.notificadoEnCamino) {
    completarNotificacionEnCaminoPedido(objetivo);
    guardarPedidos();
    renderPedidos();
  }
  if (!objetivo.notificadoEnCamino) return false;
  const idx = indexActual >= 0 ? indexActual : Number(pend.indexFinal) || 0;
  mostrarModalEnrutarTrasNotificacion(idx, objetivo.id, { abrirEnrutarDespues: true });
  return true;
}

function ofrecerNotificarSegundoTelefono(indexFinal, pedidoId, pedidoFinal, opciones, mensaje) {
  const pendientes = obtenerTelefonosPendientesNotificacionEnCamino(pedidoFinal);
  if (!pendientes.length) {
    finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones);
    return;
  }
  const otro = pendientes[0];
      mostrarModalDecision({
    titulo: 'Notificar al segundo número',
    texto: `Ya notificaste un número del pedido #${pedidoId}.\n¿Quieres notificar también al ${otro}?`,
        textoConfirmar: 'Sí, notificar',
        claseConfirmar: 'btn-notify',
    textoSecundario: 'No, continuar',
        claseSecundario: 'btn-info',
        mostrarCancelar: false,
        onConfirmar: () => {
      persistirNotificacionEnCaminoAntesDeWhatsApp(pedidoFinal, otro);
      if (opciones && opciones.abrirEnrutarDespues) {
        programarEnrutarTrasNotificacion(indexFinal, pedidoId);
      }
      abrirWhatsAppNotificarEnCamino(otro, mensaje);
      finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones);
    },
    onSecundario: () => finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones),
              onCancelar: () => {}
            });
          }

function continuarFlujoNotificacionEnCaminoTrasUno(indexFinal, pedidoId, pedidoFinal, opciones, mensaje) {
  const todos = obtenerTelefonosPedido(pedidoFinal);
  if (todos.length > 1 && obtenerTelefonosPendientesNotificacionEnCamino(pedidoFinal).length > 0) {
    ofrecerNotificarSegundoTelefono(indexFinal, pedidoId, pedidoFinal, opciones, mensaje);
    return;
  }
  finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones);
}

function ejecutarNotificacionEnCaminoParcial(indexFinal, pedidoId, pedidoFinal, opciones, mensaje) {
  const pendientes = obtenerTelefonosPendientesNotificacionEnCamino(pedidoFinal);
  if (!pendientes.length) {
    finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones);
    return;
  }
  if (pendientes.length === 1) {
    const otro = pendientes[0];
    mostrarModalDecision({
      titulo: 'Notificar al segundo número',
      texto: `Falta notificar al ${otro} del pedido #${pedidoId}.\n¿Quieres notificar ahora?`,
      textoConfirmar: 'Sí, notificar',
      claseConfirmar: 'btn-notify',
      textoSecundario: 'No, continuar',
      claseSecundario: 'btn-info',
      mostrarCancelar: false,
      onConfirmar: () => {
        persistirNotificacionEnCaminoAntesDeWhatsApp(pedidoFinal, otro);
        if (opciones && opciones.abrirEnrutarDespues) {
          programarEnrutarTrasNotificacion(indexFinal, pedidoId);
        }
        abrirWhatsAppNotificarEnCamino(otro, mensaje);
        finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones);
      },
      onSecundario: () => finalizarFlujoNotificacionEnCamino(indexFinal, pedidoId, pedidoFinal, opciones),
        onCancelar: () => {}
      });
    return;
  }
  seleccionarTelefonoConModal(pendientes, 'Notificación', (telElegido) => {
    persistirNotificacionEnCaminoAntesDeWhatsApp(pedidoFinal, telElegido);
    if (opciones && opciones.abrirEnrutarDespues) {
      programarEnrutarTrasNotificacion(indexFinal, pedidoId);
    }
    abrirWhatsAppNotificarEnCamino(telElegido, mensaje);
    continuarFlujoNotificacionEnCaminoTrasUno(indexFinal, pedidoId, pedidoFinal, opciones, mensaje);
  });
}

function minutosDelDiaRelojLocal() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

/** Saludo según la hora del dispositivo (zona local). */
function saludoPorHoraDispositivo() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'Buenos días';
  if (h >= 12 && h < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

/** Desde las 17:55 (hora local): se añade disculpa por demora (tráfico / clima). */
function debeIncluirDisculpaDemoraNotificacionEnCamino() {
  return minutosDelDiaRelojLocal() >= 17 * 60 + 55;
}

/**
 * Nombre para el saludo de WhatsApp. Vacío si el campo no es un nombre de persona
 * (número, dirección o “portería”).
 */
function nombreClienteParaSaludoNotificacion(raw) {
  const nombre = String(raw || '').trim();
  if (!nombre) return '';
  if (esValorNombrePedidoInvalido(nombre)) return '';
  if (/\d/.test(nombre)) return '';
  const n = nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (n === 'porteria' || n.includes('porteria') || /porter[ií]a/i.test(nombre)) return '';
  if (
    /\b(calle|cll|carrera|cra|kr|avenida|av\.?|transversal|transv|diagonal|dg|manzana|mz|apartamento|apto|conjunto|urbanizacion|barrio|torre)\b/.test(
      n
    )
  ) {
    return '';
  }
  return nombre;
}

function construirMensajeNotificarEnCamino(pedido) {
  const nombre = nombreClienteParaSaludoNotificacion(pedido?.nombre);
  const saludo = saludoPorHoraDispositivo();
  const conDisculpa = debeIncluirDisculpaDemoraNotificacionEnCamino();
  const monto = montoACobrarParaNotificacionEnCamino(pedido);
  const esCambio = pedidoEsCambioParaNotificacion(pedido);
  const incluirMediosPago = !esCambio && monto > 0;
  const bloquePago = incluirMediosPago ? construirBloquePagoNotificacion() : '';

  const nombreTienda = nombreTiendaDePedido(pedido);
  const anuncioCamino = conDisculpa
    ? `Soy el mensajero externo de ${nombreTienda}. Te pido disculpas por la demora: por clima o por tráfico los pedidos se han demorado. Te confirmo que ya *VOY EN CAMINO* hacia tu ubicación de entrega y que *aún no he llegado*.`
    : `Te confirmo que ya *VOY EN CAMINO* hacia tu ubicación de entrega y que *aún no he llegado*.`;

  const consideraciones = [
    'Estate pendiente del celular: te llamaré por WhatsApp para notificarte mi llegada al punto.',
  ];
  if (esCambio) {
    consideraciones.push('Ten el pedido listo para el cambio.');
  } else if (monto > 0) {
    consideraciones.push(
      `Ten el dinero en mano: $${monto.toLocaleString('es-CO')}.`
    );
  }
  consideraciones.push(
    'Mi tiempo de espera es de *10 minutos* desde la primera llamada realizada por WhatsApp.'
  );

  const cierreCamino =
    'Te recuerdo que *VOY EN CAMINO* hacia tu ubicación de entrega y que *aún no he llegado*.';

  const partes = [
    nombre ? `${saludo}, ${nombre}` : saludo,
    '',
    anuncioCamino,
    '',
    'Por favor ten en cuenta:',
    consideraciones.map((l) => `- ${l}`).join('\n'),
  ];
  if (bloquePago) {
    partes.push('', bloquePago);
  }
  partes.push('', cierreCamino, '', nombre ? `Gracias por tu compra, ${nombre}.` : 'Gracias por tu compra.');
  return partes.join('\n');
}

function continuarTrasAbrirWhatsAppNotificacion(indexFinal, pedidoId, pedidoFinal, opts) {
  const pendientes = obtenerTelefonosPendientesNotificacionEnCamino(pedidoFinal);
  if (pendientes.length > 0) {
    programarSegundoTelefonoTrasNotificacion(indexFinal, pedidoId);
    window.setTimeout(() => {
      try {
        ofrecerSegundoTelefonoTrasNotificacionSiPendiente();
      } catch (_e) {}
    }, 500);
    return;
  }
  if (opts && opts.abrirEnrutarDespues) {
    programarEnrutarTrasNotificacion(indexFinal, pedidoId);
    window.setTimeout(() => {
      try {
        ofrecerEnrutarTrasNotificacionSiPendiente();
      } catch (_e) {}
    }, 500);
  }
}

async function notificarEnCamino(index, pedidoId, opciones = {}) {
  const { pedido, indexActual } = obtenerPedidoPorId(pedidoId, index);
  const indexFinal = indexActual >= 0 ? indexActual : index;
  const pedidoFinal = pedido || pedidos[indexFinal];
  if (!pedidoFinal) return;
  if (
    !esSesionMensajero() &&
    idTiendaPedido(pedidoFinal) !== String(tiendaActivaId || TIENDA_DEFAULT_ID)
  ) {
    mostrarToast('Este pedido no pertenece a la tienda activa.', 'warning');
    return;
  }

  if (!pedidoFinal.notificadoEnCamino) limpiarNotificacionEnCaminoPedido(pedidoFinal);

  if (pedidoSinTelefonoParaNotificar(pedidoFinal)) {
    if (opciones && opciones.abrirEnrutarDespues) abrirNavegacion('apps', indexFinal, pedidoId);
    return;
  }

  const tels = obtenerTelefonosPedido(pedidoFinal);
  if (!tels.length) {
    if (opciones && opciones.abrirEnrutarDespues) abrirNavegacion('apps', indexFinal, pedidoId);
    return;
  }

  await refrescarPaymentConfigDesdeServidor();
  const requiereMediosPago = montoACobrarParaNotificacionEnCamino(pedidoFinal) > 0;
  const mediosListos = mediosPagoNotificacionListos(obtenerMediosPagoListosParaNotificar());
  if (requiereMediosPago && !mediosListos) {
    abrirConfigNotificacionParaNotificar(indexFinal, pedidoId, opciones);
    return;
  }

  const mensaje = construirMensajeNotificarEnCamino(pedidoFinal);
  const opts = { abrirEnrutarDespues: true, ...opciones };

  const enviarA = (telElegido) => {
    persistirNotificacionEnCaminoAntesDeWhatsApp(pedidoFinal, telElegido);
    abrirWhatsAppNotificarEnCamino(telElegido, mensaje);
    continuarTrasAbrirWhatsAppNotificacion(indexFinal, pedidoId, pedidoFinal, opts);
  };

  enviarA(tels[0]);
}

// --- Mapa: marcadores y ruta ---

/** Umbral para avisar de pedidos con la misma zona / muy cercanos (metros). */
const UMBRAL_M_AVISO_UBICACION_DUPLICADA = 45;
/** Umbral para separar visualmente dos pines que quedarían encima (metros). */
const UMBRAL_M_SEPARAR_PINES_MAPA = 38;
/** Radio del círculo al separar pines superpuestos (metros). */
const RADIO_SEPARACION_PIN_METROS = 24;

function distanciaMetrosEntreCoords(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const t1 = (lat1 * Math.PI) / 180;
  const t2 = (lat2 * Math.PI) / 180;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(t1) * Math.cos(t2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function htmlPopupPedidoMapa(pedidoId, productos) {
  const lista = htmlProductosArrayMultilinea(productos);
  return (
    '<div style="padding:5px;min-width:200px;">' +
    `<h3 style="margin:0 0 10px 0;color:#4CAF50;font-size:16px;">Pedido #${(pedidoDeMarcador(pedidoId) || {}).id || pedidoId}</h3>` +
    `<p style="margin:5px 0;"><strong>Productos:</strong><br>${lista}</p>` +
    '</div>'
  );
}

function generarMensajeUbicacionesMuyCercanas() {
  const activos = pedidosVistaOperacion().filter(
    (p) => !p.cancelado && p.coords && Number.isFinite(p.coords.lat) && Number.isFinite(p.coords.lng)
  );
  const pares = [];
  const visto = new Set();
  for (let i = 0; i < activos.length; i++) {
    for (let j = i + 1; j < activos.length; j++) {
      const a = activos[i];
      const b = activos[j];
      const d = distanciaMetrosEntreCoords(a.coords.lat, a.coords.lng, b.coords.lat, b.coords.lng);
      if (d <= UMBRAL_M_AVISO_UBICACION_DUPLICADA) {
        const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
        if (!visto.has(key)) {
          visto.add(key);
          pares.push({ a: a.id, b: b.id, d });
        }
      }
    }
  }
  if (pares.length === 0) return '';
  let msg =
    'Varios pedidos comparten ubicación o están muy cerca (menos de ~' +
    UMBRAL_M_AVISO_UBICACION_DUPLICADA +
    ' m). En el mapa los pines se muestran ligeramente separados para distinguirlos; la ruta sigue usando las coordenadas reales de cada pedido.\n\n';
  msg += pares.map((p) => `• Pedidos #${p.a} y #${p.b} (~${Math.round(p.d)} m)`).join('\n');
  return msg;
}

/**
 * Si dos marcadores quedan casi en el mismo punto, los reparte en círculo (solo posición visual).
 * latReal/lngReal conservan las coordenadas reales del pedido.
 */
function aplicarSeparacionVisualMarcadores() {
  if (!mapa || marcadores.length < 2) return;
  const n = marcadores.length;
  const datos = marcadores.map((item) => {
    const lat = item.latReal != null ? item.latReal : item.marker.getLatLng().lat;
    const lng = item.lngReal != null ? item.lngReal : item.marker.getLatLng().lng;
    return { item, lat, lng };
  });
  const parent = datos.map((_, i) => i);
  function find(i) {
    return parent[i] === i ? i : (parent[i] = find(parent[i]));
  }
  function union(i, j) {
    i = find(i);
    j = find(j);
    if (i !== j) parent[j] = i;
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (
        distanciaMetrosEntreCoords(datos[i].lat, datos[i].lng, datos[j].lat, datos[j].lng) <=
        UMBRAL_M_SEPARAR_PINES_MAPA
      ) {
        union(i, j);
      }
    }
  }
  const grupos = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!grupos.has(r)) grupos.set(r, []);
    grupos.get(r).push(i);
  }
  const radBase = RADIO_SEPARACION_PIN_METROS / 111320;
  grupos.forEach((indices) => {
    if (indices.length < 2) return;
    const centroLat = indices.reduce((s, idx) => s + datos[idx].lat, 0) / indices.length;
    const centroLng = indices.reduce((s, idx) => s + datos[idx].lng, 0) / indices.length;
    const radLat = radBase * (indices.length > 4 ? 1.35 : 1);
    indices.forEach((idx, k) => {
      const ang = (2 * Math.PI * k) / indices.length;
      const dLat = radLat * Math.cos(ang);
      const dLng = (radLat * Math.sin(ang)) / Math.cos((centroLat * Math.PI) / 180);
      const newLat = centroLat + dLat;
      const newLng = centroLng + dLng;
      const { item } = datos[idx];
      const pedidoId = item.pedidoId;
      const p = pedidoDeMarcador(pedidoId);
      const prods = p?.productos || [];
      mapa.removeLayer(item.marker);
      const marker = L.marker([newLat, newLng], {
        icon: iconoMarcadorDePedido(pedidoId),
      }).addTo(mapa);
      marker.bindPopup(htmlPopupPedidoMapa(pedidoId, prods));
      const ix = marcadores.findIndex((m) => Number(m.pedidoId) === Number(pedidoId));
      if (ix >= 0) {
        marcadores[ix] = {
          pedidoId,
          storageId: item.storageId,
          marker,
          latReal: datos[idx].lat,
          lngReal: datos[idx].lng,
        };
      }
    });
  });
}

let marcadoresRefreshTimer = null;
let marcadoresRefreshOpts = null;

function actualizarMarcadores(opciones) {
  const opts = opciones || {};
  if (!marcadoresRefreshOpts) {
    marcadoresRefreshOpts = { conservarVista: !!opts.conservarVista };
  } else if (!opts.conservarVista) {
    marcadoresRefreshOpts.conservarVista = false;
  }
  if (marcadoresRefreshTimer) clearTimeout(marcadoresRefreshTimer);
  marcadoresRefreshTimer = setTimeout(() => {
    marcadoresRefreshTimer = null;
    const listo = marcadoresRefreshOpts || {};
    marcadoresRefreshOpts = null;
    actualizarMarcadoresAhora(listo);
  }, 160);
}

function actualizarMarcadoresAhora(opciones) {
  if (!mapa) return;
  const conservarVista = !!(opciones && opciones.conservarVista);
  if (!conservarVista) mapaAjustado = false;
  marcadores.forEach(item => mapa.removeLayer(item.marker));
  marcadores = [];
  if (rutaLayer) { mapa.removeLayer(rutaLayer); rutaLayer = null; }
  if (pedidos.length === 0) return;

  let completados = 0;
  let huboSincCoordsDesdeUrl = false;
  const conUbicacion = pedidosVistaOperacion().filter(
    (p) => !p.cancelado && (String(p.mapUrl || '').trim() || (p.coords && p.coords.lat != null))
  );
  const total = conUbicacion.length;
  if (total === 0) return;

  conUbicacion.forEach((pedido) => {
    const id = esSesionMensajero() ? idAlmacenPedido(pedido) : pedido.id;
    const url = pedido.mapUrl;
    const dir = pedido.direccion;
    const prods = pedido.productos;
    const cb = () => {
      completados++;
      if (completados === total) {
        setTimeout(() => {
          if (!mapa) return;
          aplicarSeparacionVisualMarcadores();
          mapa.invalidateSize();
          ajustarVistaMapa();
          dibujarRutaEntreMarcadores();
          const aviso = generarMensajeUbicacionesMuyCercanas();
          if (aviso) {
            if (aviso !== firmaUltimoAvisoUbicacionesCercanas) {
              firmaUltimoAvisoUbicacionesCercanas = aviso;
              setTimeout(() => mostrarToast(aviso, 'warning', 10000), 200);
            }
          } else {
            firmaUltimoAvisoUbicacionesCercanas = '';
          }
          if (huboSincCoordsDesdeUrl) guardarPedidos();
        }, 100);
      }
    };

    // Si la URL trae coordenadas, mandan sobre coords guardadas (evita pin viejo al editar el enlace).
    if (url) {
      const coordsDeUrl = extraerCoordenadas(url);
      if (coordsDeUrl) {
        const prev = pedido.coords;
        if (
          !prev ||
          Math.abs(prev.lat - coordsDeUrl.lat) > 1e-7 ||
          Math.abs(prev.lng - coordsDeUrl.lng) > 1e-7
        ) {
          huboSincCoordsDesdeUrl = true;
        }
        pedido.coords = { lat: coordsDeUrl.lat, lng: coordsDeUrl.lng };
        procesarURLMapaPedido(url, id, prods, cb);
        return;
      }
      procesarURLMapaPedido(url, id, prods, (coords) => {
        if (coords) {
          pedido.coords = { lat: coords.lat, lng: coords.lng };
          pedido.mapUrl = `https://www.google.com/maps?q=${coords.lat},${coords.lng}`;
          huboSincCoordsDesdeUrl = true;
          guardarPedidos();
        }
        cb();
      });
      return;
    }

    if (
      pedido.coords &&
      Number.isFinite(pedido.coords.lat) &&
      Number.isFinite(pedido.coords.lng) &&
      estaEnZonaOperacion(pedido.coords)
    ) {
      procesarURLMapaPedido(
        `https://www.google.com/maps?q=${pedido.coords.lat},${pedido.coords.lng}`,
        id,
        prods,
        cb
      );
      return;
    }

    if (dir) {
      geocodificarDireccion(dir, id, prods, (coords) => {
        if (coords) {
          pedido.coords = { lat: coords.lat, lng: coords.lng };
          pedido.mapUrl = `https://www.google.com/maps?q=${coords.lat},${coords.lng}`;
          guardarPedidos();
        }
        cb();
      });
      return;
    }

    cb();
  });
}

function pedidoDeMarcador(pedidoId) {
  const idNum = Number(pedidoId);
  if (esSesionMensajero()) {
    const porAlmacen = pedidos.find((p) => idAlmacenPedido(p) === idNum);
    if (porAlmacen) return porAlmacen;
  }
  return pedidoVistaPorId(idNum);
}

function obtenerEstadoVisualPedido(pedidoId) {
  const pedido = pedidoDeMarcador(pedidoId);
  if (!pedido) return 'pendiente';
  if (pedido.entregado) return 'entregado';
  if (pedido.enCurso) return 'enCurso';
  return 'pendiente';
}

function datosIconoMarcador(pedidoId) {
  const pedido = pedidoDeMarcador(pedidoId);
  const color = colorTienda(pedido ? idTiendaPedido(pedido) : tiendaActivaId);
  return {
    numero: pedido && pedido.id != null ? pedido.id : pedidoId,
    estado: obtenerEstadoVisualPedido(pedidoId),
    color,
    tienda: pedido ? nombreTiendaDePedido(pedido) : '',
  };
}

function crearIconoMarcador(numPedido, estado = 'pendiente', colorTiendaMarcador, nombreTienda) {
  const fondo = normalizarColorTienda(colorTiendaMarcador) || '#2563eb';
  const texto = colorTextoSobreTienda(fondo);
  const borde = estado === 'enCurso' ? '#16a34a' : estado === 'entregado' ? '#6b7280' : '#ffffff';
  const opacidad = estado === 'entregado' ? '0.72' : '1';
  const tienda = String(nombreTienda || '').trim();
  const etiqueta = tienda
    ? `<div class="marcador-tienda-nombre" style="background:${fondo};color:${texto};">${escapeHtmlTexto(tienda)}</div>`
    : '';
  const html = `
    <div class="marcador-pedido-wrap" style="opacity:${opacidad};">
      ${etiqueta}
      <div style="background-color:${fondo};color:${texto};width:35px;height:35px;
                  border-radius:50%;display:flex;align-items:center;justify-content:center;
                  font-weight:bold;font-size:14px;border:3px solid ${borde};box-shadow:0 2px 5px rgba(0,0,0,0.3);">
        #${numPedido}
      </div>
    </div>`;
  const alto = tienda ? 58 : 35;
  return L.divIcon({
    html,
    className: 'custom-marker',
    iconSize: [tienda ? 108 : 35, alto],
    iconAnchor: [tienda ? 54 : 17, alto],
  });
}

function iconoMarcadorDePedido(pedidoId) {
  const datos = datosIconoMarcador(pedidoId);
  return crearIconoMarcador(datos.numero, datos.estado, datos.color, datos.tienda);
}

function geocodificarDireccion(direccion, pedidoId, productos, callback) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(direccion)}&limit=1`;
  fetch(url, { headers: { 'User-Agent': 'DeliveryApp/1.0' } })
    .then(r => r.json())
    .then(data => {
      if (data && data.length > 0) {
        const lat = parseFloat(data[0].lat);
        const lng = parseFloat(data[0].lon);
        if (!estaEnZonaOperacion({ lat, lng })) {
          if (callback) callback(null);
          return;
        }
        const marker = L.marker([lat, lng], { icon: iconoMarcadorDePedido(pedidoId) }).addTo(mapa);
        marker.bindPopup(
          '<div style="padding:5px;min-width:200px;">' +
            `<h3 style="margin:0 0 10px 0;color:#4CAF50;font-size:16px;">Pedido #${(pedidoDeMarcador(pedidoId) || {}).id || pedidoId}</h3>` +
            `<p style="margin:5px 0;"><strong>Dirección:</strong> ${direccion}</p>` +
            `<p style="margin:5px 0;"><strong>Productos:</strong><br>${htmlProductosArrayMultilinea(productos)}</p>` +
            '</div>'
        );
        if (pedidoId !== 'TEMP') {
          const pedidoMarcador = pedidoDeMarcador(pedidoId);
          marcadores.push({
            pedidoId,
            storageId: pedidoMarcador ? idAlmacenPedido(pedidoMarcador) : Number(pedidoId),
            marker,
            latReal: lat,
            lngReal: lng,
          });
        }
        if (callback) callback({ lat, lng });
        return;
      }
      if (callback) callback(null);
    })
    .catch(() => { if (callback) callback(null); });
}

function ajustarVistaMapa() {
  if (!mapa || mapaAjustado || marcadores.length === 0) return;
  const pts = [];
  marcadores.forEach((item) => {
    const lat = item.latReal != null ? item.latReal : item.marker.getLatLng().lat;
    const lng = item.lngReal != null ? item.lngReal : item.marker.getLatLng().lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (!estaEnZonaOperacion({ lat, lng })) return;
    pts.push(L.latLng(lat, lng));
  });
  if (pts.length === 0) return;
  if (pts.length === 1) {
    mapa.setView(pts[0], 15);
  } else {
    mapa.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 16 });
  }
  mapaAjustado = true;
}

function dibujarRutaEntreMarcadores() {
  if (!mapa || marcadores.length < 2) return;
  if (rutaLayer) { mapa.removeLayer(rutaLayer); rutaLayer = null; }

  const asegurarEstadoRuta = () => {
    const mapaEl = document.getElementById('mapa');
    if (!mapaEl) return null;
    let el = document.getElementById('estadoRutaMapa');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'estadoRutaMapa';
    el.className = 'estado-ruta-mapa';
    mapaEl.appendChild(el);
    return el;
  };
  const setEstadoRuta = (msg) => {
    const el = asegurarEstadoRuta();
    if (!el) return;
    if (!msg) { el.style.display = 'none'; el.textContent = ''; return; }
    el.textContent = msg;
    el.style.display = 'block';
  };

  const coordenadas = [];
  for (const p of pedidosVistaOperacion()) {
    if (p.cancelado) continue;
    let lat = null;
    let lng = null;
    if (p.coords && Number.isFinite(p.coords.lat) && Number.isFinite(p.coords.lng)) {
      lat = p.coords.lat;
      lng = p.coords.lng;
    } else {
      const item = marcadores.find(m => Number(m.pedidoId) === Number(p.id));
      if (item && item.latReal != null && item.lngReal != null) {
        lat = item.latReal;
        lng = item.lngReal;
      } else if (item && item.marker) {
        const ll = item.marker.getLatLng();
        lat = ll.lat;
        lng = ll.lng;
      }
    }
    if (lat != null && lng != null) coordenadas.push([lng, lat]);
  }
  if (coordenadas.length < 2) return;
  setEstadoRuta('Calculando ruta por calles…');

  // Cancelar cálculo anterior si el usuario reordena rápido.
  try { if (rutaAbortController) rutaAbortController.abort(); } catch (_e) {}
  rutaAbortController = new AbortController();
  const { signal } = rutaAbortController;

  // Pedir la ruta: primero intentamos una sola llamada con todos los puntos (más rápido).
  // Si falla, caemos a bloques (en paralelo) y unimos geometría.
  const fetchBloqueOsrm = async (coordsBloque) => {
    const coordsStr = coordsBloque.map((c) => `${c[0]},${c[1]}`).join(';');
    const resp = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson`,
      { signal }
    );
    const data = await resp.json();
    if (data.code !== 'Ok' || !data.routes?.[0]?.geometry?.coordinates) return null;
    return data.routes[0].geometry.coordinates; // [lng,lat][]
  };

  (async () => {
    try {
      const coordsRuta = [];
      const geomAll = await fetchBloqueOsrm(coordenadas);
      if (geomAll && geomAll.length >= 2) {
        coordsRuta.push(...geomAll);
      } else {
        const MAX_PUNTOS_POR_BLOQUE = 10;
        const bloques = [];
        for (let start = 0; start < coordenadas.length; start += (MAX_PUNTOS_POR_BLOQUE - 1)) {
          const bloque = coordenadas.slice(start, Math.min(start + MAX_PUNTOS_POR_BLOQUE, coordenadas.length));
          if (bloque.length >= 2) bloques.push({ start, bloque });
        }
        const resultados = await Promise.all(
          bloques.map(async (b) => ({ start: b.start, geom: await fetchBloqueOsrm(b.bloque) }))
        );
        resultados.sort((a, b) => a.start - b.start);
        for (const r of resultados) {
          if (!r.geom || r.geom.length < 2) {
            setEstadoRuta('No se pudo calcular la ruta por calles (OSRM). Reintenta o revisa conexión.');
            return;
          }
          let tramoGeom = r.geom;
          if (coordsRuta.length > 0 && tramoGeom.length > 0) tramoGeom = tramoGeom.slice(1);
          coordsRuta.push(...tramoGeom);
        }
      }
      if (coordsRuta.length < 2) {
        setEstadoRuta('No se pudo calcular la ruta por calles.');
        return;
      }
      const latlngs = coordsRuta.map((c) => [c[1], c[0]]);
      rutaLayer = L.polyline(latlngs, { color: '#2196F3', weight: 5, opacity: 0.7 }).addTo(mapa);
      setEstadoRuta('');
      rutaAbortController = null;
    } catch (_e) {
      if (_e && (_e.name === 'AbortError' || String(_e).includes('AbortError'))) return;
      setEstadoRuta('No se pudo calcular la ruta por calles. Reintenta.');
    }
  })();
}

function redibujarRutaDebounced(ms = 250) {
  try { if (rutaRedrawTimer) clearTimeout(rutaRedrawTimer); } catch (_e) {}
  rutaRedrawTimer = setTimeout(() => {
    rutaRedrawTimer = null;
    dibujarRutaEntreMarcadores();
  }, ms);
}

/** Fragmento numérico para lat/lng en URLs de Maps (acepta 4, 4.6 y -74.07). */
const _RE_COORD_MAPS = '-?\\d+(?:\\.\\d+)?';

function extraerCoordenadas(url) {
  const limpia = url.replace(/\s+/g, '').replace(/%2C/gi, ',').replace(/%40/gi, '@');
  let decoded;
  try { decoded = decodeURIComponent(limpia); } catch (e) { decoded = limpia; }

  const patronesLatLng = [
    new RegExp(`!3d(${_RE_COORD_MAPS})!4d(${_RE_COORD_MAPS})`),
    new RegExp(`@(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
    new RegExp(`[?&]q=(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
    new RegExp(`query=(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
    new RegExp(`[?&]coordinate=(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
    new RegExp(`[?&]ll=(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
    new RegExp(`place/[^@]*@(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
    new RegExp(`[?&]sll=(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
    new RegExp(`center=(${_RE_COORD_MAPS}),(${_RE_COORD_MAPS})`),
  ];
  /** En muchas URLs compactas Google usa !2d=lng y !3d=lat (orden inverso al bloque !3d/!4d). */
  const patronLngLat = new RegExp(`!2d(${_RE_COORD_MAPS})!3d(${_RE_COORD_MAPS})`);

  for (const texto of [decoded, limpia, url]) {
    for (const p of patronesLatLng) {
      const m = texto.match(p);
      if (m) {
        const lat = parseFloat(m[1]);
        const lng = parseFloat(m[2]);
        if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
          return { lat, lng };
        }
      }
    }
    const mSwap = texto.match(patronLngLat);
    if (mSwap) {
      const lng = parseFloat(mSwap[1]);
      const lat = parseFloat(mSwap[2]);
      if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        return { lat, lng };
      }
    }
  }
  return null;
}

function procesarURLMapaPedido(url, pedidoId, productos, callback) {
  if (!mapa) { if (callback) callback(); return; }

  const coords = extraerCoordenadas(url);
  if (!coords) {
    geocodificarDireccion(url, pedidoId, productos || [], callback);
    return;
  }

  const { lat, lng } = coords;
  if (!estaEnZonaOperacion(coords)) {
    if (callback) callback(null);
    return;
  }
  if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    mostrarToast(`No se pudieron extraer coordenadas válidas de la URL para el pedido #${pedidoId}.`, 'error', 8000);
    if (callback) callback();
    return;
  }

  try {
    const marker = L.marker([lat, lng], { icon: iconoMarcadorDePedido(pedidoId) }).addTo(mapa);
    marker.bindPopup(htmlPopupPedidoMapa(pedidoId, productos));
    const pedidoMarcador = pedidoDeMarcador(pedidoId);
    marcadores.push({
      pedidoId,
      storageId: pedidoMarcador ? idAlmacenPedido(pedidoMarcador) : Number(pedidoId),
      marker,
      latReal: lat,
      lngReal: lng,
    });
    if (callback) callback({ lat, lng });
  } catch (error) {
    mostrarToast(`Error al agregar marcador para el pedido #${pedidoId}: ${error.message}`, 'error', 8000);
    if (callback) callback(null);
  }
}

// --- Inicialización ---

function normalizarPedidoEnMemoria(p) {
  if (!p.hasOwnProperty('assignedTo') || p.assignedTo == null || String(p.assignedTo).trim() === '') {
    p.assignedTo = null;
  } else {
    p.assignedTo = normalizarUuidAsignacion(p.assignedTo);
  }
  if (!p.hasOwnProperty('createdBy')) p.createdBy = null;
  if (!String(p.tiendaId || '').trim()) p.tiendaId = TIENDA_DEFAULT_ID;
  if (!Array.isArray(p.productos)) p.productos = [];
  p.productos = lineasProductosPedidoNormalizadas(p);
  if (!p.hasOwnProperty('mapUrl')) p.mapUrl = '';
  if (!p.hasOwnProperty('coords') || !p.coords) p.coords = null;
  if (!p.hasOwnProperty('enCurso')) p.enCurso = false;
  if (!p.hasOwnProperty('haSidoEnrutado')) p.haSidoEnrutado = false;
  if (!p.hasOwnProperty('posicionPendiente')) p.posicionPendiente = null;
  if (!p.hasOwnProperty('entregado')) p.entregado = false;
  if (!p.hasOwnProperty('noEntregado')) p.noEntregado = false;
  if (!p.hasOwnProperty('envioRecogido')) p.envioRecogido = false;
  if (!p.hasOwnProperty('notificadoEnCamino')) p.notificadoEnCamino = false;
  if (!p.hasOwnProperty('cancelado')) p.cancelado = false;
  if (!p.hasOwnProperty('llegoDestino')) p.llegoDestino = false;
  if (!p.hasOwnProperty('metodoPagoEntrega')) p.metodoPagoEntrega = '';
  if (!p.hasOwnProperty('montoNequi')) p.montoNequi = 0;
  if (!p.hasOwnProperty('montoDaviplata')) p.montoDaviplata = 0;
  if (!p.hasOwnProperty('montoEfectivo')) p.montoEfectivo = 0;
  if (!p.hasOwnProperty('lugarEntregaFinal')) p.lugarEntregaFinal = 'cliente';
  if (!p.hasOwnProperty('porteriaRecibidoPor')) p.porteriaRecibidoPor = '';
  if (!p.hasOwnProperty('mensajeEntregaPorteria')) p.mensajeEntregaPorteria = '';
  if (!p.hasOwnProperty('pendienteNotificarClientePorteria')) p.pendienteNotificarClientePorteria = false;
  if (!p.hasOwnProperty('clienteNotificadoPorteria')) p.clienteNotificadoPorteria = false;
  if (!p.hasOwnProperty('motivoNoEntregado')) p.motivoNoEntregado = '';
  if (!p.hasOwnProperty('mensajeNoEntregadoTienda')) p.mensajeNoEntregadoTienda = '';
  if (!p.hasOwnProperty('pendienteNotificarClienteNoEntregado')) p.pendienteNotificarClienteNoEntregado = false;
  if (!p.hasOwnProperty('clienteNotificadoNoEntregado')) p.clienteNotificadoNoEntregado = false;
  if (!p.hasOwnProperty('valorOriginal')) p.valorOriginal = null;
  if (!p.hasOwnProperty('valorModificado')) p.valorModificado = false;
  if (!p.hasOwnProperty('dioCambio')) p.dioCambio = false;
  if (!p.hasOwnProperty('cambioMetodo')) p.cambioMetodo = '';
  if (!p.hasOwnProperty('montoCambio')) p.montoCambio = 0;
  if (!p.hasOwnProperty('ajusteVueltasDigitales')) p.ajusteVueltasDigitales = false;
  if (!p.hasOwnProperty('esDevolucionCliente')) p.esDevolucionCliente = false;
  if (!p.hasOwnProperty('montoDevolucion')) p.montoDevolucion = 0;
  if (!p.hasOwnProperty('metodoDevolucion')) p.metodoDevolucion = '';
  if (!p.hasOwnProperty('fechaOperacion')) p.fechaOperacion = null;
  if (!p.hasOwnProperty('telefonos')) p.telefonos = [];
  p.nombre = limpiarNombreExtraidoPedido(p.nombre);
  p.direccion = limpiarDireccionExtraidaPedido(p.direccion);
  const telsUnicos = obtenerTelefonosPedido(p);
  p.telefonos = telsUnicos;
  p.telefono = telsUnicos.length ? (telsUnicos.length === 1 ? telsUnicos[0] : telsUnicos.join(' - ')) : (p.telefono || '');
  if (p.entregado) {
    p.enCurso = false;
    p.llegoDestino = false;
    p.posicionPendiente = null;
  }
  if (p.coords && (!Number.isFinite(Number(p.coords.lat)) || !Number.isFinite(Number(p.coords.lng)))) {
    p.coords = null;
  } else if (p.coords) {
    p.coords = { lat: Number(p.coords.lat), lng: Number(p.coords.lng) };
  }
  return p;
}



const EXPORT_JSON_VERSION = 1;
/** Tope orientativo para QR único (texto compactado). */
const QR_PEDIDOS_MAX_CHARS = 2800;
/** Legado: importación de copias antiguas (solo Base64 del gzip del JSON). */
const QR_PAYLOAD_PREFIX_GZIP = 'G1';
/**
 * Respaldo copiable / QR: prefijo + Base64 URL del binario (gzip del JSON interno si reduce tamaño; si no, UTF-8).
 * No es texto JSON legible ni “archivo”; es un solo código para pegar o escanear.
 */
const QR_BLOB_PREFIX = 'D1';

function bytesEmpaquetadosSonGzip(bytes) {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function compactExportABytesBinario(obj) {
  const raw = JSON.stringify(obj);
  const enc = new TextEncoder();
  const utf8 = enc.encode(raw);
  if (typeof CompressionStream === 'undefined') {
    return { bytes: utf8, comprimido: false, jsonChars: raw.length };
  }
  try {
    const stream = new Blob([utf8]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    if (compressed.length < utf8.length) {
      return { bytes: compressed, comprimido: true, jsonChars: raw.length };
    }
  } catch (err) {
    console.warn('[app-delivery] Sin gzip para blob QR:', err);
  }
  return { bytes: utf8, comprimido: false, jsonChars: raw.length };
}

function codificarBlobQrPrefijoD1(bytes) {
  return QR_BLOB_PREFIX + uint8ToBase64Url(bytes);
}

let qrPartesEstado = { partes: [], idx: 0 };
let qrcodeLoaderPromise = null;

function cargarScriptExterno(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

async function asegurarLibreriaQr() {
  if (typeof QRCode !== 'undefined') return true;
  if (!qrcodeLoaderPromise) {
    qrcodeLoaderPromise = (async () => {
      const fuentes = [
        './node_modules/qrcode/build/qrcode.min.js',
        'https://cdn.jsdelivr.net/npm/qrcode@1.5.3/build/qrcode.min.js',
        'https://unpkg.com/qrcode@1.5.3/build/qrcode.min.js',
      ];
      let ultimoError = null;
      for (const src of fuentes) {
        try {
          await cargarScriptExterno(src);
          if (typeof QRCode !== 'undefined') return true;
        } catch (e) {
          ultimoError = e;
        }
      }
      if (ultimoError) throw ultimoError;
      return typeof QRCode !== 'undefined';
    })().finally(() => {
      // Permite reintento manual si la red estuvo caída.
      qrcodeLoaderPromise = null;
    });
  }
  try {
    return await qrcodeLoaderPromise;
  } catch (_e) {
    return false;
  }
}

function dibujarQrPorImagenFallback(wrap, contenido) {
  if (!wrap) return;
  const img = document.createElement('img');
  img.alt = 'Código QR de respaldo';
  img.style.width = 'min(280px, 100%)';
  img.style.height = 'auto';
  img.style.aspectRatio = '1 / 1';
  img.style.objectFit = 'contain';
  img.style.display = 'block';
  img.style.border = '1px solid #e2e8f0';
  img.style.background = '#fff';
  // Fallback sin librería QR local/global.
  img.src = `https://quickchart.io/qr?size=280&margin=2&text=${encodeURIComponent(contenido)}`;
  img.onerror = () => {
    wrap.innerHTML = '<p style="color:#b91c1c;">No se pudo generar QR (librería y fallback sin respuesta). Usa Copiar texto.</p>';
  };
  wrap.appendChild(img);
}

async function renderQrParteActual(modal) {
  const wrap = modal.querySelector('#qrPedidosCanvasWrap');
  const aviso = modal.querySelector('#qrPedidosAviso');
  if (!wrap) return;
  wrap.innerHTML = '';

  const partes = qrPartesEstado.partes || [];
  const total = partes.length;
  const idx = Math.max(0, Math.min(qrPartesEstado.idx || 0, total - 1));
  qrPartesEstado.idx = idx;
  if (total === 0) {
    wrap.innerHTML = '<p style="color:#b91c1c;">No hay datos para generar QR.</p>';
    return;
  }

  if (!(await asegurarLibreriaQr())) {
    dibujarQrPorImagenFallback(wrap, partes[idx]);
    return;
  }

  const canvas = document.createElement('canvas');
  wrap.appendChild(canvas);
  QRCode.toCanvas(
    canvas,
    partes[idx],
    { width: 280, margin: 2, errorCorrectionLevel: 'L' },
    (err) => {
      if (err) {
        console.error(err);
        wrap.innerHTML = '<p style="color:#b91c1c;">No se pudo generar este QR. Usa Copiar texto.</p>';
        return;
      }
      if (aviso && total > 1) {
        aviso.style.display = 'block';
        aviso.textContent = 'Modo QR único activo.';
      }
    }
  );
}

function serializarPedidosParaExportar() {
  return JSON.stringify(
    {
      version: EXPORT_JSON_VERSION,
      exportedAt: new Date().toISOString(),
      pedidos: deduplicarPedidosPorId(pedidos),
    },
    null,
    2
  );
}

function pedidoAObjetoCompacto(p) {
  if (!p) return { i: 0 };
  const o = { i: p.id };
  if (p.nombre) o.n = p.nombre;
  if (p.telefono) o.t = p.telefono;
  if (Array.isArray(p.telefonos) && p.telefonos.length) o.ts = p.telefonos;
  if (p.direccion) o.d = p.direccion;
  if (p.valor != null && String(p.valor) !== '0') o.v = p.valor;
  if (p.textoOriginal) o.x = p.textoOriginal;
  if (p.mapUrl) o.u = p.mapUrl;
  if (p.coords && Number.isFinite(Number(p.coords.lat)) && Number.isFinite(Number(p.coords.lng))) {
    o.c = [
      Math.round(Number(p.coords.lat) * 1e5) / 1e5,
      Math.round(Number(p.coords.lng) * 1e5) / 1e5,
    ];
  }
  if (Array.isArray(p.productos) && p.productos.length) o.pr = p.productos;
  if (p.assignedTo) o.at = p.assignedTo;
  if (p.createdBy) o.cb = p.createdBy;
  if (p.enCurso) o.ec = 1;
  if (p.posicionPendiente != null && p.posicionPendiente !== '') o.pp = p.posicionPendiente;
  if (p.entregado) o.ee = 1;
  if (p.noEntregado) o.ne = 1;
  if (p.envioRecogido) o.er = 1;
  if (p.notificadoEnCamino) o.nc = 1;
  if (p.llegoDestino) o.ld = 1;
  if (p.cancelado) o.ca = 1;
  if (p.metodoPagoEntrega) o.mp = p.metodoPagoEntrega;
  if (Number(p.montoNequi)) o.mn = Number(p.montoNequi);
  if (Number(p.montoDaviplata)) o.md = Number(p.montoDaviplata);
  if (Number(p.montoEfectivo)) o.me = Number(p.montoEfectivo);
  if (p.esDevolucionCliente) o.dv = 1;
  if (Number(p.montoDevolucion)) o.mdv = Number(p.montoDevolucion);
  if (p.metodoDevolucion) o.mtv = p.metodoDevolucion;
  if (p.tiendaId) o.td = p.tiendaId;
  if (Number(p.storageId) > 0) o.sid = Number(p.storageId);
  return o;
}

function pedidoDesdeObjetoCompacto(c) {
  if (!c || typeof c !== 'object') return null;
  const id = Number(c.i);
  if (!Number.isFinite(id)) return null;
  const plain = {
    id,
    nombre: c.n,
    telefono: c.t,
    telefonos: Array.isArray(c.ts) ? c.ts : [],
    direccion: c.d,
    valor: c.v != null ? c.v : '0',
    textoOriginal: c.x,
    mapUrl: c.u,
    productos: Array.isArray(c.pr) ? c.pr : [],
    assignedTo: c.at != null ? c.at : null,
    createdBy: c.cb != null ? c.cb : null,
    enCurso: !!c.ec,
    posicionPendiente: c.pp != null ? c.pp : null,
    entregado: !!c.ee,
    noEntregado: !!c.ne,
    envioRecogido: !!c.er,
    notificadoEnCamino: !!c.nc,
    llegoDestino: !!c.ld,
    cancelado: !!c.ca,
    metodoPagoEntrega: c.mp || '',
    montoNequi: Number(c.mn ?? 0),
    montoDaviplata: Number(c.md ?? 0),
    montoEfectivo: Number(c.me ?? 0),
    esDevolucionCliente: !!c.dv,
    montoDevolucion: Number(c.mdv ?? 0),
    metodoDevolucion: c.mtv || '',
    tiendaId: c.td || undefined,
    storageId: Number(c.sid) > 0 ? Number(c.sid) : undefined,
  };
  if (Array.isArray(c.c) && c.c.length >= 2) {
    plain.coords = { lat: Number(c.c[0]), lng: Number(c.c[1]) };
  }
  return pedidoDesdeObjetoImport(plain);
}

function uint8ToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUint8Array(b64url) {
  let b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4;
  if (pad) b64 += '='.repeat(4 - pad);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function descomprimirGzipBytesAJson(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const out = await new Response(stream).arrayBuffer();
  return new TextDecoder('utf-8').decode(out);
}

/** Legado G1: el Base64 envuelve solo bytes gzip del texto JSON. */
async function descomprimirGzipBase64UrlABase64Payload(b64url) {
  const bytes = base64UrlToUint8Array(b64url);
  return descomprimirGzipBytesAJson(bytes);
}

async function decodificarPrefijoD1AObjeto(s) {
  const b64 = s.slice(QR_BLOB_PREFIX.length);
  if (!b64) throw new Error('Datos incompletos después de D1.');
  const bytes = base64UrlToUint8Array(b64);
  let jsonText;
  if (bytesEmpaquetadosSonGzip(bytes)) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error(
        'Este navegador no puede abrir el código comprimido. Usa Chrome/Firefox reciente o importa un .json desde Exportar.'
      );
    }
    jsonText = await descomprimirGzipBytesAJson(bytes);
  } else {
    jsonText = new TextDecoder('utf-8').decode(bytes);
  }
  return JSON.parse(jsonText);
}

async function prepararCadenaParaQrPedidos() {
  const lista = deduplicarPedidosPorId(pedidos);
  const obj = { v: 2, t: Date.now(), p: lista.map(pedidoAObjetoCompacto) };
  const { bytes, comprimido, jsonChars } = await compactExportABytesBinario(obj);
  const payloadStr = codificarBlobQrPrefijoD1(bytes);
  return { payloadStr, comprimido, sinComprimirChars: jsonChars };
}

async function parsearTextoImportPedidosUniversal(texto) {
  const s = String(texto || '').trim().replace(/^\uFEFF/, '');
  if (!s) throw new Error('Vacío');
  if (s.startsWith(QR_BLOB_PREFIX)) {
    return decodificarPrefijoD1AObjeto(s);
  }
  if (s.startsWith(QR_PAYLOAD_PREFIX_GZIP)) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error(
        'Este navegador no puede abrir respaldos antiguos (G1). Prueba otro navegador o importa un .json exportado.'
      );
    }
    const inner = await descomprimirGzipBase64UrlABase64Payload(s.slice(QR_PAYLOAD_PREFIX_GZIP.length));
    return JSON.parse(inner);
  }
  return JSON.parse(s);
}

function exportarPedidosJson() {
  // Se conserva el nombre de función para no romper el onclick existente del menú.
  abrirModalRespaldoTexto();
}

async function abrirModalRespaldoTexto() {
  cerrarMenuUsuario();
  let modal = document.getElementById('modalTextoRespaldo');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modalTextoRespaldo';
    modal.className = 'modal-no-entregado-backdrop';
    modal.innerHTML =
      '<div class="modal-no-entregado-card modal-qr-pedidos-card">' +
      '<h3>Respaldo en texto</h3>' +
      '<p class="modal-qr-ayuda">Copia este código completo (<code>D1…</code>). No es JSON legible.</p>' +
      '<label for="textoRespaldoPayload" class="qr-pedidos-label">Código de respaldo</label>' +
      '<textarea id="textoRespaldoPayload" class="qr-pedidos-textarea" readonly rows="6" spellcheck="false"></textarea>' +
      '<div class="qr-pedidos-acciones">' +
      '<button type="button" class="btn-primary" onclick="copiarTextoRespaldo()">' + uiIcon('copy') + ' Copiar texto</button>' +
      '<button type="button" class="modal-no-entregado-close" onclick="cerrarModalTextoRespaldo()">Cerrar</button>' +
      '</div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) cerrarModalTextoRespaldo();
    });
  }

  const textarea = modal.querySelector('#textoRespaldoPayload');
  if (!textarea) return;
  try {
    const prep = await prepararCadenaParaQrPedidos();
    textarea.value = prep.payloadStr || '';
  } catch (e) {
    console.error(e);
    textarea.value = '';
    mostrarToast('No se pudo preparar el respaldo en texto.', 'error');
  }
  modal.style.display = 'flex';
}

function copiarTextoRespaldo() {
  const ta = document.getElementById('textoRespaldoPayload');
  if (!ta || !ta.value) return;
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, ta.value.length);
  const texto = ta.value;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(texto).then(
      () => mostrarToast('Texto copiado.', 'success'),
      () => copiarPayloadQrPedidosFallback(texto)
    );
  } else {
    copiarPayloadQrPedidosFallback(texto);
  }
}

function cerrarModalTextoRespaldo() {
  const modal = document.getElementById('modalTextoRespaldo');
  if (modal) modal.style.display = 'none';
}

function pedidoDesdeObjetoImport(o) {
  if (!o || typeof o !== 'object') return null;
  const id = Number(o.id);
  if (!Number.isFinite(id)) return null;
  let productos = [];
  if (Array.isArray(o.productos)) productos = o.productos;
  else if (typeof o.productos === 'string') {
    try {
      const p = JSON.parse(o.productos);
      productos = Array.isArray(p) ? p : [];
    } catch (_e) {
      productos = [];
    }
  }
  let coords = null;
  if (o.coords && Number.isFinite(Number(o.coords.lat)) && Number.isFinite(Number(o.coords.lng))) {
    coords = { lat: Number(o.coords.lat), lng: Number(o.coords.lng) };
  } else if (o.coords_lat != null && o.coords_lng != null) {
    const la = Number(o.coords_lat);
    const ln = Number(o.coords_lng);
    if (Number.isFinite(la) && Number.isFinite(ln)) coords = { lat: la, lng: ln };
  }
  const posPend = Number.isInteger(Number(o.posicionPendiente))
    ? Number(o.posicionPendiente)
    : (Number.isInteger(Number(o.posicion_pendiente)) ? Number(o.posicion_pendiente) : null);
  const merged = {
    ...pedidoNuevoBase(),
    id,
    tiendaId: String(o.tiendaId || o.tienda_id || TIENDA_DEFAULT_ID),
    storageId: Number(o.storageId || o.storage_id) > 0 ? Number(o.storageId || o.storage_id) : undefined,
    assignedTo: o.assignedTo != null ? normalizarUuidAsignacion(o.assignedTo) : (o.assigned_to ? normalizarUuidAsignacion(o.assigned_to) : null),
    createdBy: o.createdBy ?? o.created_by ?? null,
    nombre: o.nombre || '',
    telefono: o.telefono || '',
    direccion: o.direccion || '',
    valor: String(o.valor != null ? o.valor : '0'),
    textoOriginal: o.textoOriginal || o.texto_original || '',
    mapUrl: o.mapUrl || o.map_url || '',
    coords,
    productos,
    enCurso: !!(o.enCurso ?? o.en_curso),
    posicionPendiente: posPend,
    entregado: !!o.entregado,
    noEntregado: !!(o.noEntregado ?? o.no_entregado),
    envioRecogido: !!(o.envioRecogido ?? o.envio_recogido),
    notificadoEnCamino: !!(o.notificadoEnCamino ?? o.notificado_en_camino),
    llegoDestino: !!(o.llegoDestino ?? o.llego_destino),
    cancelado: !!o.cancelado,
    metodoPagoEntrega: o.metodoPagoEntrega || o.metodo_pago_entrega || '',
    montoNequi: Number(o.montoNequi ?? o.monto_nequi ?? 0),
    montoDaviplata: Number(o.montoDaviplata ?? o.monto_daviplata ?? 0),
    montoEfectivo: Number(o.montoEfectivo ?? o.monto_efectivo ?? 0),
    esDevolucionCliente: !!(o.esDevolucionCliente ?? o.es_devolucion_cliente),
    montoDevolucion: Number(o.montoDevolucion ?? o.monto_devolucion ?? 0),
    metodoDevolucion: o.metodoDevolucion || o.metodo_devolucion || '',
  };
  return normalizarPedidoEnMemoria(merged);
}

function extraerListaPedidosDeImportParsed(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (typeof data === 'object' && data.v === 2 && Array.isArray(data.p)) {
    return data.p.map(pedidoDesdeObjetoCompacto).filter(Boolean);
  }
  if (typeof data === 'object' && Array.isArray(data.pedidos)) return data.pedidos;
  return [];
}

function aplicarPedidosImportados(lista) {
  const mapped = lista.map(pedidoDesdeObjetoImport).filter(Boolean);
  return deduplicarPedidosPorId(mapped);
}

function aplicarImportacionPedidosDesdeLista(lista, reemplazar) {
  const incoming = aplicarPedidosImportados(lista);
  if (reemplazar) {
    pedidos = incoming;
  } else {
    const byId = new Map(pedidos.map((p) => [clavePedido(p), p]));
    incoming.forEach((p) => byId.set(clavePedido(p), p));
    pedidos = deduplicarPedidosPorId(Array.from(byId.values()));
  }
  if (pedidos.length > 0) {
    nextPedidoId = Math.max(...pedidos.map((p) => p.id), 0) + 1;
  } else {
    nextPedidoId = 1;
  }
  guardarPedidos();
  renderPedidos();
  actualizarMarcadores();
  cerrarModalImportarRespaldo();
  requestAnimationFrame(() => {
    mostrarToast(`Importación lista: ${incoming.length} pedido(s).`, 'success');
  });
}

async function importarPedidosDesdeTextoPlano(texto, origen = 'texto pegado') {
  let data;
  try {
    data = await parsearTextoImportPedidosUniversal(String(texto || ''));
  } catch (e) {
    console.error(e);
    mostrarToast(`No se pudo leer el ${origen}. Verifica el formato (D1… o JSON válido).`, 'error', 8000);
    return false;
  }
  const lista = extraerListaPedidosDeImportParsed(data);
  if (lista.length === 0) {
    mostrarToast(`El ${origen} no contiene una lista de pedidos válida.`, 'error', 8000);
    return false;
  }
  cerrarModalImportarRespaldo();
  return await new Promise((resolve) => {
    mostrarModalDecision({
      titulo: 'Importar pedidos',
      texto:
        '¿Cómo quieres importar?\n\n• Reemplazar todo: borra los pedidos actuales y deja solo los importados.\n• Combinar: mezcla; si un id coincide, gana el importado.',
      textoConfirmar: 'Reemplazar todo',
      textoCancelar: 'Combinar',
      mostrarSecundario: false,
      onConfirmar: () => {
        aplicarImportacionPedidosDesdeLista(lista, true);
        resolve(true);
      },
      onCancelar: () => {
        aplicarImportacionPedidosDesdeLista(lista, false);
        resolve(true);
      }
    });
  });
}

function abrirModalImportarRespaldo() {
  if (sesionUsuario && !esSesionAdmin()) {
    mostrarToast('Solo un administrador puede importar pedidos.', 'warning');
    return;
  }
  cerrarMenuUsuario();
  let modal = document.getElementById('modalImportarRespaldo');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modalImportarRespaldo';
    modal.className = 'modal-no-entregado-backdrop';
    modal.innerHTML =
      '<div class="modal-no-entregado-card modal-qr-pedidos-card">' +
      '<h3>Importar respaldo</h3>' +
      '<p class="modal-qr-ayuda">Pega aquí el código de respaldo completo (D1…).</p>' +
      '<label for="textoImportarRespaldo" class="qr-pedidos-label">Texto de respaldo</label>' +
      '<textarea id="textoImportarRespaldo" class="qr-pedidos-textarea" rows="6" spellcheck="false" placeholder="Pega aquí el texto D1..."></textarea>' +
      '<div class="qr-pedidos-acciones">' +
      '<button type="button" class="btn-primary" onclick="confirmarImportarRespaldoPegado()">Importar texto pegado</button>' +
      '<button type="button" class="modal-no-entregado-close" onclick="cerrarModalImportarRespaldo()">Cerrar</button>' +
      '</div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) cerrarModalImportarRespaldo();
    });
  }
  const ta = modal.querySelector('#textoImportarRespaldo');
  if (ta) ta.value = '';
  modal.style.display = 'flex';
}

async function confirmarImportarRespaldoPegado() {
  const ta = document.getElementById('textoImportarRespaldo');
  if (!ta) return;
  const texto = String(ta.value || '').trim();
  if (!texto) {
    mostrarToast('Pega el texto de respaldo antes de importar.', 'warning');
    ta.focus();
    return;
  }
  try {
    const ok = await importarPedidosDesdeTextoPlano(texto, 'texto pegado');
    if (ok) cerrarModalImportarRespaldo();
  } catch (e) {
    console.error(e);
    mostrarToast('No se pudo importar el texto pegado. Verifica que esté completo y comience con D1…', 'error', 8000);
  }
}

function cerrarModalImportarRespaldo() {
  const modal = document.getElementById('modalImportarRespaldo');
  if (modal) modal.style.display = 'none';
}

function copiarPayloadQrPedidos() {
  const ta = document.getElementById('qrPedidosPayload');
  if (!ta || !ta.value) return;
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, ta.value.length);
  const texto = ta.value;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(texto).then(
      () =>
        mostrarToast(
          'Copiado. En el otro equipo pega el código para restaurar pedidos (D1…).',
          'success',
          8000
        ),
      () => copiarPayloadQrPedidosFallback(texto)
    );
  } else {
    copiarPayloadQrPedidosFallback(texto);
  }
}

function copiarPayloadQrPedidosFallback(texto) {
  try {
    document.execCommand('copy');
    mostrarToast('Copiado. Si no funcionó, selecciona el texto manualmente.', 'info', 7000);
  } catch (_e) {
    mostrarToast('Selecciona el texto del cuadro y cópialo con Ctrl+C.', 'warning', 8000);
  }
}

async function abrirModalQrPedidos() {
  cerrarMenuUsuario();
  let modal = document.getElementById('modalQrPedidos');
  if (modal && !modal.querySelector('#qrPedidosPayload')) {
    modal.remove();
    modal = null;
  }
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modalQrPedidos';
    modal.className = 'modal-no-entregado-backdrop';
    modal.innerHTML =
      '<div class="modal-no-entregado-card modal-qr-pedidos-card">' +
      '<h3>Respaldo QR / copiar</h3>' +
      '<p class="modal-qr-ayuda">Este respaldo no es JSON legible: es un código <code>D1…</code> compacto. Esta vista genera solo un QR.</p>' +
      '<div id="qrPedidosCanvasWrap" class="qr-pedidos-canvas-wrap"></div>' +
      '<p id="qrPedidosAviso" class="qr-pedidos-aviso" style="display:none;"></p>' +
      '<div class="qr-pedidos-acciones">' +
      '<button type="button" class="modal-no-entregado-close" onclick="cerrarModalQrPedidos()">Cerrar</button>' +
      '</div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) cerrarModalQrPedidos();
    });
  }
  const aviso = modal.querySelector('#qrPedidosAviso');
  const wrap = modal.querySelector('#qrPedidosCanvasWrap');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (aviso) {
    aviso.style.display = 'none';
    aviso.textContent = '';
  }

  let payloadStr;
  let comprimido = false;
  let sinComprimirChars = 0;
  try {
    const prep = await prepararCadenaParaQrPedidos();
    payloadStr = prep.payloadStr;
    comprimido = prep.comprimido;
    sinComprimirChars = prep.sinComprimirChars;
  } catch (e) {
    console.error(e);
    wrap.innerHTML = '<p style="color:#b91c1c;">No se pudo preparar el respaldo.</p>';
    modal.style.display = 'flex';
    return;
  }

  qrPartesEstado = { partes: [payloadStr], idx: 0 };

  const partesAviso = [];
  if (comprimido) partesAviso.push(`Compresión interna activa (equivalente ~${sinComprimirChars} caracteres sin binario).`);
  if (payloadStr.length > QR_PEDIDOS_MAX_CHARS) {
    partesAviso.push('El respaldo es demasiado grande para un QR único. Reduce pedidos o usa respaldo en texto.');
  }
  if (partesAviso.length && aviso) {
    aviso.style.display = 'block';
    aviso.textContent = partesAviso.join(' ');
  }

  await renderQrParteActual(modal);
  modal.style.display = 'flex';
}

function cerrarModalQrPedidos() {
  const modal = document.getElementById('modalQrPedidos');
  if (modal) modal.style.display = 'none';
}

function cargarPedidosDesdeLocalStorage() {
  migrarCachePedidosDesdeClavesAntiguas();
  cargarPedidosLocalRev();
  cargarPedidosCatalogRev();
  cargarRutaLocalRev();
  const raw = cargarCachePedidos();
  pedidos = filtrarPedidosEliminados(
    deduplicarPedidosPorId((raw || []).map(normalizarPedidoEnMemoria))
  ).map(alinearNotificacionSiSiguePendiente);
  if (pedidos.length > 0) {
    nextPedidoId = Math.max(...pedidos.map((p) => p.id), 0) + 1;
  } else {
    nextPedidoId = 1;
  }
}

let authHayUsuarios = false;

let operacionInicialPintada = false;

function pintarListasYMapa() {
  renderPedidos();
  if (!mapa) void initMap();
  else actualizarMarcadores({ conservarVista: false });
}

function pintarOperacionDesdeLocal() {
  cargarCatalogoTiendasLocal();
  cargarPaymentConfigLocal();
  cargarPedidosDesdeLocalStorage();
  actualizarTextoCabeceraUsuario();
  if (!appEstaOnline()) {
    pintarListasYMapa();
    operacionInicialPintada = true;
  }
}

async function sincronizarOperacionEnSegundoPlano() {
  if (!sesionUsuario || !appEstaOnline()) return;
  const firma = firmaPedidosParaRefresco();
  try {
    await cargarTiendasDesdeApi();
  } catch (e) {
    console.error(e);
  }
  if (!operacionInicialPintada) {
    pintarListasYMapa();
    operacionInicialPintada = true;
  }
  const firmaTrasTienda = firmaPedidosParaRefresco();
  const tiendaTrasCarga = String(tiendaActivaId || '');
  try {
    await refrescarPedidosDesdeApi();
  } catch (e) {
    console.error(e);
    if (pedidos.length === 0) {
    mostrarToast(
      `No se pudieron cargar los pedidos del servidor: ${String(e.message || e)}`,
      'error',
      9000
    );
    }
  }
  if (esSesionAdmin()) {
    try {
    await cargarMensajerosParaAsignacion();
    } catch (e) {
      console.error(e);
    }
  }
  try {
    await refrescarPaymentConfigDesdeServidor();
  } catch (e) {
    console.error(e);
  }
  const cambioDatos =
    firma !== firmaPedidosParaRefresco() ||
    firmaTrasTienda !== firmaPedidosParaRefresco() ||
    tiendaTrasCarga !== String(tiendaActivaId || '');
  if (cambioDatos || esSesionAdmin()) {
    renderPedidos();
    actualizarMarcadores({ conservarVista: true });
  }
}

async function iniciarApp() {
  if (!sesionUsuario) return;
  aplicarVisibilidadPorRol();
  exponerDebugAppDelivery();
  actualizarBannerOffline();
  configurarFlushSyncPedidosAlSalir();
  configurarRefrescoPedidosMensajero();
  pintarOperacionDesdeLocal();
  if (!appEstaOnline() && pedidos.length === 0) {
    mostrarToast('Sin internet y no hay pedidos guardados aún. Conéctate una vez para cargarlos.', 'warning', 9000);
  }
  aplicarVisibilidadPorRol();

  configurarArrastrePointerOrdenEntrega();
  configurarFabNavegacionScroll();

  cargarConfigNotificacionEnUI();
  const modalConfig = document.getElementById('modalConfigNotificacion');
  if (modalConfig) {
    modalConfig.addEventListener('click', (e) => {
      if (e.target === modalConfig) cerrarConfigNotificacion();
    });
  }

  document.addEventListener('click', (ev) => {
    const wrap = document.querySelector('.app-header-menu-wrap');
    if (wrap && !wrap.contains(ev.target)) cerrarMenuUsuario();
  });

  const bulkBtn = document.getElementById('bulkAssignBtn');
  if (bulkBtn && !bulkBtn.dataset.bound) {
    bulkBtn.dataset.bound = '1';
    bulkBtn.addEventListener('click', () => {
      void asignarActivosBulkDesdeBarra();
    });
  }

  window.setTimeout(() => {
    try {
      if (!ofrecerSegundoTelefonoTrasNotificacionSiPendiente()) {
        ofrecerEnrutarTrasNotificacionSiPendiente();
      }
    } catch (_e) {}
  }, 400);
  void sincronizarOperacionEnSegundoPlano();
  try {
    await restaurarVistaAppSesionTrasInicio();
  } catch (e) {
    console.error(e);
  }
}

async function cerrarSesionApp() {
  cerrarMenuUsuario();
  try {
      if (sesionUsuario && esSesionAdmin() && appEstaOnline() && edicionPedidosEnEstaSesion && hayPedidosSyncPendiente()) {
        if (syncRemotoTimer) {
          clearTimeout(syncRemotoTimer);
          syncRemotoTimer = null;
        }
        await forzarSyncPedidosAhora();
      }
  } catch (e) {
    console.error(e);
  }
  guardarSesionUsuarioCache(null);
  setAuthToken('');
  sesionUsuario = null;
  try {
    sessionStorage.removeItem(AUTH_TAB_SESSION_KEY);
    sessionStorage.removeItem(VISTA_APP_SESSION_KEY);
  } catch (_e) {}
  window.location.reload();
}

async function entrarAppConSesion(user) {
  const usuarioAnteriorId = sesionUsuario?.id;
  const cambioUsuario =
    usuarioAnteriorId != null && String(usuarioAnteriorId) !== String(user.id);

  if (user.role !== 'admin') {
    limpiarVistaAppSesion();
    quitarEstiloPreRestoreUsuariosRoles();
    asegurarVistaPrincipalVisibleTrasPerderPreRestore();
  }

  if (cambioUsuario) {
    pedidos = [];
    nextPedidoId = 1;
  }

  sesionUsuario = user;
  guardarSesionUsuarioCache(user);
  setAuthTabUserId(user.id);
  const tokenActual = getAuthToken();
  if (tokenActual) setAuthToken(tokenActual, user.id);

  document.documentElement.classList.remove('auth-layout');
  document.body.classList.remove('auth-layout');
  const pa = document.getElementById('pantallaAuth');
  const main = document.getElementById('mainApp');
  if (pa) pa.style.display = 'none';
  if (main) main.style.display = '';
  actualizarTextoCabeceraUsuario();
  aplicarVisibilidadPorRol();
  cargarPaymentConfigLocal();
  await iniciarApp();
}

function configurarMostrarContrasenaLogin() {
  const chk = document.getElementById('loginMostrarPass');
  const input = document.getElementById('loginPass');
  if (!chk || !input) return;
  chk.addEventListener('change', () => {
    input.type = chk.checked ? 'text' : 'password';
  });
}

function switchAuthTab(which) {
  const tabLogin = document.getElementById('authTabLogin');
  const tabReg = document.getElementById('authTabRegistro');
  const formLogin = document.getElementById('formLogin');
  const formReg = document.getElementById('formRegistro');
  const esLogin = which === 'login';
  if (tabLogin) {
    tabLogin.classList.toggle('active', esLogin);
    tabLogin.setAttribute('aria-selected', esLogin ? 'true' : 'false');
  }
  if (tabReg) {
    tabReg.classList.toggle('active', !esLogin);
    tabReg.setAttribute('aria-selected', esLogin ? 'false' : 'true');
  }
  if (formLogin) formLogin.style.display = esLogin ? 'block' : 'none';
  if (formReg) formReg.style.display = esLogin ? 'none' : 'block';
  if (!esLogin) actualizarTextosRegistroAuth();
  if (which === 'login' || which === 'registro') {
    try {
      sessionStorage.setItem(AUTH_TAB_SESSION_KEY, which);
    } catch (_e) {}
  }
}

function correoPareceValido(correo) {
  const e = String(correo || '').trim().toLowerCase();
  if (e.length < 5 || e.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

async function onSubmitLogin(ev) {
  ev.preventDefault();
  const login = String(document.getElementById('loginIdentifier')?.value || '').trim();
  const p = String(document.getElementById('loginPass')?.value || '');
  const err = document.getElementById('authFormError');
  if (err) err.textContent = '';
  if (!correoPareceValido(login)) {
    if (err) err.textContent = 'Escribe el correo con el que te registraste.';
    return;
  }
  limpiarVistaAppSesion();
  quitarEstiloPreRestoreUsuariosRoles();
  try {
    const data = await apiJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ login, password: p }),
    });
    setAuthToken(data.token, data.user.id);
    await entrarAppConSesion(data.user);
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
  }
}

async function onSubmitRegistro(ev) {
  ev.preventDefault();
  const u = String(document.getElementById('regUser')?.value || '').trim();
  const email = String(document.getElementById('regEmail')?.value || '').trim();
  const p = String(document.getElementById('regPass')?.value || '');
  const err = document.getElementById('authFormError');
  if (err) err.textContent = '';
  if (!u) {
    if (err) err.textContent = 'Indica un nombre para mostrar en la app.';
    return;
  }
  if (!correoPareceValido(email)) {
    if (err) err.textContent = 'Indica un correo electrónico válido. Cada correo solo puede usarse en una cuenta.';
    return;
  }
  try {
    const data = await apiJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: u, email, password: p }),
    });
    setAuthToken(data.token, data.user.id);
    authHayUsuarios = true;
    await entrarAppConSesion(data.user);
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
    if (e.detail) mostrarToast(String(e.detail), 'warning', 8000);
  }
}

function actualizarTextosRegistroAuth() {
  const btn = document.getElementById('regSubmitBtn');
  const lab = document.getElementById('regUserLabel');
  if (authHayUsuarios) {
    if (btn) btn.textContent = 'Registrarse';
    if (lab) lab.textContent = 'Nombre en la app';
  } else {
    if (btn) btn.textContent = 'Crear administrador (primer usuario)';
    if (lab) lab.textContent = 'Nombre del administrador en la app';
  }
}

/** Token temporal para POST /api/auth/reset-password desde el modal de recuperación. */
let modalRecuperarResetToken = '';
let modalRecuperarEmailComprobado = '';

function resetUiModalRecuperarClave() {
  const err = document.getElementById('modalRecuperarError');
  const noExiste = document.getElementById('modalRecuperarNoExiste');
  const bloqueExiste = document.getElementById('modalRecuperarBloqueExiste');
  const bloquePass = document.getElementById('modalRecuperarBloqueNuevaPass');
  const bloqueCorreo = document.getElementById('modalRecuperarBloqueCorreo');
  const accIni = document.getElementById('modalRecuperarAccionesInicial');
  const btnComprobar = document.getElementById('btnComprobarCorreoRecuperar');
  const btnAct = document.getElementById('btnModalActualizarPass');
  const hint = document.getElementById('modalRecuperarHintExiste');
  const p1 = document.getElementById('modalRecuperarPass1');
  const p2 = document.getElementById('modalRecuperarPass2');
  const errP = document.getElementById('modalRecuperarPassError');
  if (err) err.textContent = '';
  if (noExiste) {
    noExiste.style.display = 'none';
    noExiste.textContent = '';
  }
  if (bloqueExiste) bloqueExiste.style.display = 'none';
  if (bloquePass) bloquePass.style.display = 'none';
  if (bloqueCorreo) bloqueCorreo.style.display = 'block';
  if (accIni) accIni.style.display = 'flex';
  if (btnComprobar) btnComprobar.style.display = '';
  if (btnAct) btnAct.style.display = 'none';
  if (hint) hint.textContent = 'Correo registrado. Continúa para restablecer la contraseña.';
  if (p1) p1.value = '';
  if (p2) p2.value = '';
  if (errP) errP.textContent = '';
  modalRecuperarResetToken = '';
  modalRecuperarEmailComprobado = '';
}

function abrirModalRecuperarClave() {
  const modal = document.getElementById('modalRecuperarClave');
  const inp = document.getElementById('recuperarEmail');
  const ayuda = document.getElementById('modalRecuperarAyuda');
  resetUiModalRecuperarClave();
  if (inp) inp.value = '';
  if (inp) inp.disabled = false;
  if (ayuda) {
    ayuda.textContent =
      'Comprueba si tu correo está registrado. Si existe, podrás elegir una contraseña nueva aquí mismo (no se envía correo).';
  }
  if (modal) {
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
  }
}

function cerrarModalRecuperarClave() {
  const modal = document.getElementById('modalRecuperarClave');
  resetUiModalRecuperarClave();
  const inp = document.getElementById('recuperarEmail');
  if (inp) {
    inp.value = '';
    inp.disabled = false;
  }
  if (modal) {
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
  }
}

async function comprobarCorreoParaRecuperacion() {
  const inp = document.getElementById('recuperarEmail');
  const err = document.getElementById('modalRecuperarError');
  const noExiste = document.getElementById('modalRecuperarNoExiste');
  const bloqueExiste = document.getElementById('modalRecuperarBloqueExiste');
  const btnAct = document.getElementById('btnModalActualizarPass');
  const btnComprobar = document.getElementById('btnComprobarCorreoRecuperar');
  if (err) err.textContent = '';
  if (noExiste) {
    noExiste.style.display = 'none';
    noExiste.textContent = '';
  }
  const email = String(inp?.value || '').trim();
  if (!correoPareceValido(email)) {
    if (err) err.textContent = 'Escribe un correo válido.';
    return;
  }
  try {
    const data = await apiJson('/api/auth/check-email-for-recovery', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    if (!data.exists) {
      if (noExiste) {
        noExiste.style.display = 'block';
        noExiste.textContent = 'No hay ninguna cuenta registrada con ese correo.';
      }
      if (bloqueExiste) bloqueExiste.style.display = 'none';
      if (btnAct) btnAct.style.display = 'none';
      return;
    }
    modalRecuperarEmailComprobado = email;
    if (inp) inp.disabled = true;
    if (btnComprobar) btnComprobar.style.display = 'none';
    if (bloqueExiste) bloqueExiste.style.display = 'block';
    if (btnAct) btnAct.style.display = 'block';
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
    if (e.detail) mostrarToast(String(e.detail), 'warning', 8000);
  }
}

async function solicitarTokenRecuperacionDesdeModal() {
  const err = document.getElementById('modalRecuperarError');
  const hint = document.getElementById('modalRecuperarHintExiste');
  const btnAct = document.getElementById('btnModalActualizarPass');
  const bloquePass = document.getElementById('modalRecuperarBloqueNuevaPass');
  if (err) err.textContent = '';
  const email = modalRecuperarEmailComprobado || String(document.getElementById('recuperarEmail')?.value || '').trim();
  if (!correoPareceValido(email)) {
    if (err) err.textContent = 'Escribe un correo válido.';
    return;
  }
  try {
    const data = await apiJson('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    const token = String(data.resetToken || '').trim();
    if (token) {
      modalRecuperarResetToken = token;
      if (bloquePass) bloquePass.style.display = 'block';
      if (btnAct) btnAct.style.display = 'none';
      const bloqueExiste = document.getElementById('modalRecuperarBloqueExiste');
      if (bloqueExiste) bloqueExiste.style.display = 'none';
      mostrarToast(data.message || 'Escribe tu nueva contraseña.', 'success', 6000);
      return;
    }
    if (err) err.textContent = 'No se pudo obtener el enlace de recuperación. Intenta de nuevo.';
  } catch (e) {
    const det = e.detail ? ` ${String(e.detail)}` : '';
    const texto = `${String(e.message || e)}${det}`.trim();
    if (err) err.textContent = texto;
    mostrarToast(texto, 'error', 10000);
  }
}

async function guardarNuevaContrasenaModalRecuperar() {
  const err = document.getElementById('modalRecuperarPassError');
  const token = String(modalRecuperarResetToken || '').trim();
  const p1 = String(document.getElementById('modalRecuperarPass1')?.value || '');
  const p2 = String(document.getElementById('modalRecuperarPass2')?.value || '');
  if (err) err.textContent = '';
  if (!token) {
    if (err) err.textContent = 'Sesión de recuperación no válida. Cierra y vuelve a empezar.';
    return;
  }
  if (p1.length < 6) {
    if (err) err.textContent = 'La contraseña debe tener al menos 6 caracteres.';
    return;
  }
  if (p1 !== p2) {
    if (err) err.textContent = 'Las contraseñas no coinciden.';
    return;
  }
  try {
    const data = await apiJson('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password: p1 }),
    });
    setAuthToken(data.token, data.user.id);
    cerrarModalRecuperarClave();
    resetUiModalRecuperarClave();
    await entrarAppConSesion(data.user);
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
  }
}

function volverModalRecuperarAOtroCorreo() {
  const inp = document.getElementById('recuperarEmail');
  resetUiModalRecuperarClave();
  if (inp) {
    inp.value = '';
    inp.disabled = false;
  }
}

function cancelarFormNuevaPassModalRecuperar() {
  const bloquePass = document.getElementById('modalRecuperarBloqueNuevaPass');
  const bloqueExiste = document.getElementById('modalRecuperarBloqueExiste');
  const btnAct = document.getElementById('btnModalActualizarPass');
  const errP = document.getElementById('modalRecuperarPassError');
  modalRecuperarResetToken = '';
  if (bloquePass) bloquePass.style.display = 'none';
  if (bloqueExiste) bloqueExiste.style.display = 'block';
  if (btnAct) btnAct.style.display = 'block';
  if (errP) errP.textContent = '';
  const p1 = document.getElementById('modalRecuperarPass1');
  const p2 = document.getElementById('modalRecuperarPass2');
  if (p1) p1.value = '';
  if (p2) p2.value = '';
}

function inicializarVistaResetDesdeUrl() {
  const p = new URLSearchParams(window.location.search);
  const t = p.get('reset');
  if (!t) return false;
  window.__passwordResetToken = decodeURIComponent(t);
  const main = document.getElementById('authBloquePrincipal');
  const blk = document.getElementById('authBloqueReset');
  if (main) main.style.display = 'none';
  if (blk) blk.style.display = 'block';
  return true;
}

function cancelarVistaResetPassword() {
  window.__passwordResetToken = '';
  const main = document.getElementById('authBloquePrincipal');
  const blk = document.getElementById('authBloqueReset');
  if (blk) blk.style.display = 'none';
  if (main) main.style.display = 'block';
  const errR = document.getElementById('authResetError');
  if (errR) errR.textContent = '';
  try {
    history.replaceState({}, '', window.location.pathname || '/');
  } catch (_e) {}
}

async function guardarNuevaContrasenaDesdeReset() {
  const token = window.__passwordResetToken;
  const err = document.getElementById('authResetError');
  const p1 = String(document.getElementById('resetPassNueva')?.value || '');
  const p2 = String(document.getElementById('resetPassNueva2')?.value || '');
  if (err) err.textContent = '';
  if (!token) {
    if (err) err.textContent = 'Falta el enlace de recuperación. Solicita uno nuevo.';
    return;
  }
  if (p1.length < 6) {
    if (err) err.textContent = 'La contraseña debe tener al menos 6 caracteres.';
    return;
  }
  if (p1 !== p2) {
    if (err) err.textContent = 'Las contraseñas no coinciden.';
    return;
  }
  try {
    const data = await apiJson('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password: p1 }),
    });
    setAuthToken(data.token, data.user.id);
    cancelarVistaResetPassword();
    await entrarAppConSesion(data.user);
  } catch (e) {
    if (err) err.textContent = String(e.message || e);
  }
}

function etiquetaEstadoPedidoResumida(p) {
  if (!p) return '—';
  if (p.cancelado) return 'Cancelado';
  if (p.entregado) return p.noEntregado ? 'No entregado' : 'Entregado';
  if (p.enCurso) return 'En ruta';
  return 'Pendiente';
}

function pedidosAsignadosAMensajero(userId) {
  const key = String(userId ?? '');
  return pedidosDeTiendaActiva().filter((p) => String(p.assignedTo || '') === key);
}

function htmlPedidosAsignadosLista(asignados) {
  if (!asignados.length) {
    return '<p class="usuarios-roles-sin-pedidos">Ningún pedido asignado en este momento.</p>';
  }
  let lis = '';
  for (const pedido of asignados) {
    const val = formatearDigitosMilesEsCo(String(pedido.valor || '0'));
    const nombre = escapeHtmlTexto(String(pedido.nombre || 'Sin nombre'));
    const estado = escapeHtmlTexto(etiquetaEstadoPedidoResumida(pedido));
    lis += `<li><span class="usuarios-roles-pedido-id">#${escapeHtmlTexto(String(pedido.id))}</span> <span class="usuarios-roles-pedido-nombre">${nombre}</span> <span class="usuarios-roles-pedido-meta">${estado} · $${escapeHtmlTexto(val)}</span></li>`;
  }
  return `<ul class="usuarios-roles-pedidos-lista">${lis}</ul>`;
}

function htmlCardPedidosYPagosMensajero(titulo, asignados) {
  const totales = calcularTotalesEntregaPedidos(asignados);
  return (
    `<article class="usuarios-roles-mensajero-card">` +
    `<h4 class="usuarios-roles-mensajero-nombre">${escapeHtmlTexto(titulo)}</h4>` +
    htmlPedidosAsignadosLista(asignados) +
    `<div class="usuarios-roles-mensajero-pagos">${htmlBloqueTotalesResumen(totales, { ocultarTotalDelDia: true })}</div>` +
    `</article>`
  );
}

function renderPanelAsignacionesMensajeros() {
  const host = document.getElementById('usuariosRolesAsignaciones');
  if (!host) return;
  if (!esSesionAdmin()) {
    host.innerHTML = '';
    return;
  }

  renderTotalesAdminPorMensajero();

  const vacioMensajeros =
    '<p class="usuarios-roles-asignaciones-vacio">No hay mensajeros registrados. Crea usuarios con rol mensajero para ver asignaciones aquí.</p>';

  if (!listaMensajerosCache.length) {
    if (pedidos.length === 0) {
      host.innerHTML = vacioMensajeros;
      return;
    }
    const porAsignado = new Map();
    for (const p of pedidosDeTiendaActiva()) {
      const k = uidPedidoAsignado(p);
      if (!porAsignado.has(k)) porAsignado.set(k, []);
      porAsignado.get(k).push(p);
    }
    const partes = [];
    const keysOrden = [...porAsignado.keys()].sort((a, b) => {
      if (a === '') return -1;
      if (b === '') return 1;
      return a.localeCompare(b, undefined, { numeric: true });
    });
    for (const k of keysOrden) {
      const list = porAsignado.get(k);
      const titulo = k === '' ? 'Sin asignar' : `Mensajero (id ${k})`;
      partes.push(htmlCardPedidosYPagosMensajero(titulo, list));
    }
    host.innerHTML = partes.join('');
    return;
  }

  const chunks = [];
  for (const m of listaMensajerosCache) {
    const asignados = pedidosAsignadosAMensajero(m.id);
    const titulo = String(m.username || `Usuario #${m.id}`);
    chunks.push(htmlCardPedidosYPagosMensajero(titulo, asignados));
  }

  const sinAsignar = pedidosDeTiendaActiva().filter((p) => uidPedidoAsignado(p) === '');
  if (sinAsignar.length) {
    chunks.push(htmlCardPedidosYPagosMensajero('Sin asignar', sinAsignar));
  }

  const idsEnLista = new Set(listaMensajerosCache.map((x) => String(x.id)));
  const idsOrfanos = new Set();
  for (const p of pedidosDeTiendaActiva()) {
    const a = uidPedidoAsignado(p);
    if (a && !idsEnLista.has(a)) idsOrfanos.add(a);
  }
  for (const orphanId of [...idsOrfanos].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))) {
    const subset = pedidosDeTiendaActiva().filter((p) => uidPedidoAsignado(p) === orphanId);
    chunks.push(htmlCardPedidosYPagosMensajero(`Mensajero (id ${orphanId})`, subset));
  }

  host.innerHTML = chunks.join('');
}

async function actualizarPanelAsignacionesMensajerosDesdeApi() {
  try {
    await refrescarPedidosDesdeApi();
    renderPedidos();
    actualizarMarcadores();
  } catch (_e) {}
  renderPanelAsignacionesMensajeros();
}

function quitarEstiloPreRestoreUsuariosRoles() {
  const st = document.getElementById(PRE_RESTORE_USUARIOS_ROLES_STYLE_ID);
  if (st) st.remove();
}

/** Si el `<head>` ocultó la vista principal (anti-parpadeo), revierte el DOM con estilos en línea. */
function asegurarVistaPrincipalVisibleTrasPerderPreRestore() {
  const page = document.getElementById('pageUsuariosRoles');
  const principal = document.getElementById('appVistaPrincipal');
  if (page) {
    page.style.display = 'none';
    page.setAttribute('aria-hidden', 'true');
  }
  if (principal) {
    principal.style.display = '';
    principal.removeAttribute('aria-hidden');
  }
}

function guardarVistaAppSesionUsuariosRoles() {
  try {
    sessionStorage.setItem(VISTA_APP_SESSION_KEY, VISTA_APP_USUARIOS_ROLES);
    if (sesionUsuario?.id != null) {
      sessionStorage.setItem(VISTA_APP_USER_SESSION_KEY, String(sesionUsuario.id));
    }
  } catch (_e) {}
}

function limpiarVistaAppSesion() {
  try {
    sessionStorage.removeItem(VISTA_APP_SESSION_KEY);
    sessionStorage.removeItem(VISTA_APP_USER_SESSION_KEY);
  } catch (_e) {}
}

function vistaAppSesionEsUsuariosRoles() {
  try {
    return sessionStorage.getItem(VISTA_APP_SESSION_KEY) === VISTA_APP_USUARIOS_ROLES;
  } catch (_e) {
    return false;
  }
}

async function mostrarUiPaginaUsuariosRoles() {
  try {
    const legacy = document.getElementById('modalUsuariosAdmin');
    if (legacy) legacy.remove();
    const page = document.getElementById('pageUsuariosRoles');
    const principal = document.getElementById('appVistaPrincipal');
    const pageHistorial = document.getElementById('pageHistorialEntregas');
    if (pageHistorial) {
      pageHistorial.style.display = 'none';
      pageHistorial.setAttribute('aria-hidden', 'true');
    }
    if (principal) {
      principal.style.display = 'none';
      principal.setAttribute('aria-hidden', 'true');
    }
    if (page) {
      page.style.display = 'block';
      page.removeAttribute('aria-hidden');
    }
    await refrescarListaUsuariosPagina();
    await refrescarMediosPagoTiendaDesdeServidor();
    cargarMediosPagoTiendaEnUI();
    cargarTelefonoConfirmacionTiendaEnUI();
    scrollToTopApp();
  } finally {
    quitarEstiloPreRestoreUsuariosRoles();
  }
}

async function restaurarVistaAppSesionTrasInicio() {
  if (vistaAppSesionEsHistorialEntregas() && (esSesionAdmin() || esSesionMensajero())) {
    await mostrarUiPaginaHistorialEntregas();
    return;
  }
  if (!esSesionAdmin()) {
    limpiarVistaAppSesion();
    quitarEstiloPreRestoreUsuariosRoles();
    asegurarVistaPrincipalVisibleTrasPerderPreRestore();
    return;
  }
  if (vistaAppSesionEsHistorialEntregas()) {
    await mostrarUiPaginaHistorialEntregas();
    return;
  }
  if (!vistaAppSesionEsUsuariosRoles()) {
    quitarEstiloPreRestoreUsuariosRoles();
    return;
  }
  await mostrarUiPaginaUsuariosRoles();
}

function cerrarPaginaUsuariosRoles() {
  limpiarVistaAppSesion();
  const page = document.getElementById('pageUsuariosRoles');
  const principal = document.getElementById('appVistaPrincipal');
  if (page) {
    page.style.display = 'none';
    page.setAttribute('aria-hidden', 'true');
  }
  if (principal) {
    principal.style.display = '';
    principal.removeAttribute('aria-hidden');
  }
  scrollToTopApp();
}

async function refrescarListaUsuariosPagina() {
  const host = document.getElementById('usuariosRolesLista');
  if (!host) return;
  host.innerHTML = '<p class="modal-usuarios-cargando">Cargando…</p>';
  try {
    const data = await apiJson('/api/users', { method: 'GET' });
    const users = data.users || [];
    if (users.length === 0) {
      host.innerHTML = '<p>Sin usuarios.</p>';
    } else {
    host.innerHTML = '';
    const tabla = document.createElement('table');
    tabla.className = 'modal-usuarios-tabla';
    tabla.innerHTML =
      '<thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Modificar valor</th><th class="modal-usuarios-th-acciones" scope="col"><span class="visually-hidden">Acciones</span></th></tr></thead><tbody></tbody>';
    const tb = tabla.querySelector('tbody');
    for (const u of users) {
      const tr = document.createElement('tr');
      const soy = sesionUsuario && Number(u.id) === Number(sesionUsuario.id);
      const mail = u.email ? escapeHtmlTexto(u.email) : '<span class="modal-usuarios-sin-correo">—</span>';
      const esMensajero = u.role === 'mensajero';
      tr.innerHTML = `
        <td>${escapeHtmlTexto(u.username)}${soy ? ' <span class="modal-usuarios-yo">(tú)</span>' : ''}</td>
        <td class="modal-usuarios-correo-celda">${mail}</td>
        <td>
          <select class="modal-usuarios-rol-select" data-user-id="${u.id}" ${soy ? 'disabled' : ''}>
            <option value="admin"${u.role === 'admin' ? ' selected' : ''}>Administrador</option>
            <option value="mensajero"${u.role === 'mensajero' ? ' selected' : ''}>Mensajero</option>
          </select>
        </td>
        <td class="modal-usuarios-perm-valor-celda">
          ${
            esMensajero
              ? `<label class="modal-usuarios-perm-valor-label"><input type="checkbox" class="modal-usuarios-perm-valor-check" data-user-id="${u.id}" ${u.puedeModificarValor ? 'checked' : ''}> Permitir</label>`
              : '<span class="modal-usuarios-sin-correo">—</span>'
          }
        </td>
        <td class="modal-usuarios-acciones-celda"></td>`;
      if (!soy) {
        const sel = tr.querySelector('select');
        sel.addEventListener('change', () => {
          void cambiarRolUsuario(Number(u.id), sel.value);
        });
        const accTd = tr.querySelector('.modal-usuarios-acciones-celda');
        const btnDel = document.createElement('button');
        btnDel.type = 'button';
        btnDel.className = 'modal-usuarios-btn-eliminar';
        btnDel.title = 'Eliminar usuario';
        btnDel.setAttribute('aria-label', 'Eliminar usuario');
        btnDel.innerHTML = uiIcon('trash');
        btnDel.addEventListener('click', () => {
          void eliminarUsuarioAdminDesdeModal(Number(u.id), String(u.username || ''));
        });
        accTd.appendChild(btnDel);
      }
      const chk = tr.querySelector('.modal-usuarios-perm-valor-check');
      if (chk) {
        chk.addEventListener('change', () => {
          void cambiarPuedeModificarValorUsuario(Number(u.id), !!chk.checked, chk);
        });
      }
      tb.appendChild(tr);
    }
    host.appendChild(tabla);
    }
  } catch (e) {
    host.innerHTML = `<p class="modal-usuarios-error">${escapeHtmlTexto(String(e.message || e))}</p>`;
  }
  await cargarMensajerosParaAsignacion();
  if (appEstaOnline()) {
    try {
      await refrescarPedidosDesdeApi();
    } catch (_e) {}
  }
  renderPanelAsignacionesMensajeros();
  renderTotalesAdminPorMensajero();
}

async function cambiarRolUsuario(userId, role) {
  try {
    await apiJson(`/api/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
    await refrescarListaUsuariosPagina();
    renderPedidos();
    actualizarMarcadores();
    mostrarToast('Rol actualizado', 'success');
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
    await refrescarListaUsuariosPagina();
  }
}

async function cambiarPuedeModificarValorUsuario(userId, puede, checkboxEl) {
  try {
    await apiJson(`/api/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ puedeModificarValor: !!puede }),
    });
    mostrarToast(
      puede
        ? 'El mensajero podrá confirmar y modificar el valor de los pedidos'
        : 'El mensajero ya no podrá modificar el valor de los pedidos',
      'success'
    );
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
    if (checkboxEl) checkboxEl.checked = !puede;
  }
}

async function eliminarUsuarioAdminDesdeModal(userId, nombreVisible) {
  const etiqueta = nombreVisible.trim() || `usuario #${userId}`;
  const ok = window.confirm(
    `¿Eliminar la cuenta «${etiqueta}»?\n\nLos pedidos que tuviera asignados ese mensajero quedarán sin asignar. Esta acción no se puede deshacer.`
  );
  if (!ok) return;
  try {
    await apiJson(`/api/users/${userId}`, { method: 'DELETE' });
    mostrarToast('Usuario eliminado', 'success');
    try {
      await refrescarPedidosDesdeApi();
    } catch (_e) {}
    await refrescarListaUsuariosPagina();
    renderPedidos();
    actualizarMarcadores();
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
    await refrescarListaUsuariosPagina();
  }
}

async function crearUsuarioDesdeModal() {
  const u = String(document.getElementById('nuevoUsuarioNombre')?.value || '').trim();
  const email = String(document.getElementById('nuevoUsuarioEmail')?.value || '').trim();
  const p = String(document.getElementById('nuevoUsuarioPass')?.value || '');
  const role = String(document.getElementById('nuevoUsuarioRol')?.value || 'mensajero');
  if (!u) {
    mostrarToast('Indica un nombre en la app.', 'warning');
    return;
  }
  if (!correoPareceValido(email)) {
    mostrarToast('Indica un correo electrónico válido y que no esté ya registrado.', 'warning');
    return;
  }
  try {
    await apiJson('/api/users', {
      method: 'POST',
      body: JSON.stringify({ username: u, email, password: p, role }),
    });
    document.getElementById('nuevoUsuarioNombre').value = '';
    const em = document.getElementById('nuevoUsuarioEmail');
    if (em) em.value = '';
    document.getElementById('nuevoUsuarioPass').value = '';
    await refrescarListaUsuariosPagina();
    renderPedidos();
    mostrarToast('Usuario creado', 'success');
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
  }
}

async function abrirPaginaUsuariosRoles() {
  cerrarMenuUsuario();
  if (!esSesionAdmin()) return;
  guardarVistaAppSesionUsuariosRoles();
  await mostrarUiPaginaUsuariosRoles();
}

/** Fecha local YYYY-MM-DD para agrupar el historial del día. */
function fechaOperacionHoyLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function sellarFechaOperacionPedido(pedido) {
  if (!pedido) return;
  if (!pedido.fechaOperacion) pedido.fechaOperacion = fechaOperacionHoyLocal();
}

/** Pedidos que entran al historial del día (ya finalizados). */
function pedidoEstaFinalizadoParaHistorial(pedido) {
  if (!pedido) return false;
  if (pedido.cancelado) return true;
  if (pedido.entregado) return true; // incluye entregado, no entregado y portería
  return false;
}

/**
 * Pedidos finalizados antes del historial no tienen fechaOperacion.
 * Se les asigna la fecha de hoy para que aparezcan al abrir/actualizar el historial.
 * @returns {number} cantidad de pedidos a los que se selló fecha
 */
function asegurarFechasOperacionPedidosFinalizados() {
  const hoy = fechaOperacionHoyLocal();
  let n = 0;
  for (const p of pedidos) {
    if (!pedidoEstaFinalizadoParaHistorial(p)) continue;
    if (p.fechaOperacion) continue;
    p.fechaOperacion = hoy;
    n += 1;
  }
  if (n > 0) guardarPedidos();
  return n;
}

function formatearFechaHistorialEs(fechaIso) {
  const m = String(fechaIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(fechaIso || '—');
  const meses = [
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
  ];
  const mes = meses[Number(m[2]) - 1] || m[2];
  return `${Number(m[3])} de ${mes} de ${m[1]}`;
}

function estadoPedidoParaHistorial(p) {
  if (!p) return 'entregado';
  if (p.esDevolucionCliente || p.cancelado || (p.noEntregado && p.envioRecogido)) return 'devuelto';
  if (p.noEntregado) return 'sin_entregar';
  return 'entregado';
}

function etiquetaEstadoHistorial(estado) {
  if (estado === 'devuelto') return 'Devuelto';
  if (estado === 'sin_entregar') return 'Sin entregar';
  return 'Entregado';
}

function resumenHistorialDesdePedidosPorFecha(fecha, tiendaId) {
  const tid = String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID);
  const delDia = pedidos.filter(
    (p) => p && String(p.fechaOperacion || '') === String(fecha) && idTiendaPedido(p) === tid
  );
  const entregadosLista = delDia.filter(
    (p) => p.entregado && !p.noEntregado && !p.cancelado && !p.esDevolucionCliente
  );
  const sinEntregarLista = delDia.filter((p) => p.noEntregado && !p.envioRecogido);
  const devolucionesLista = delDia.filter((p) => p.esDevolucionCliente);
  const devueltosLista = delDia.filter(
    (p) => p.cancelado || (p.noEntregado && p.envioRecogido) || p.esDevolucionCliente
  );
  const pagadosNequi = entregadosLista.filter((p) => Number(p.montoNequi || 0) > 0).length;
  const recogidoTotal = entregadosLista.reduce((s, p) => s + obtenerValorAReclamarPedido(p), 0);
  const conMontos = [...entregadosLista, ...devolucionesLista];
  const recogidoEfectivo = conMontos.reduce((s, p) => s + Number(p.montoEfectivo || 0), 0);
  const recogidoNequi = conMontos.reduce((s, p) => s + Number(p.montoNequi || 0), 0);
  const recogidoDaviplata = conMontos.reduce((s, p) => s + Number(p.montoDaviplata || 0), 0);
  const enviosPagoMensajero =
    entregadosLista.length +
    devolucionesLista.length +
    delDia.filter((p) => p.noEntregado && p.envioRecogido).length;
  const pagadoMensajero = enviosPagoMensajero * TARIFA_PAGO_MENSAJERO;
  const aEntregarTienda = Math.max(recogidoTotal - pagadoMensajero, 0);

  const porMap = new Map();
  for (const p of delDia) {
    const uid = uidPedidoAsignado(p) || '';
    const key = uid || '__sin__';
    if (!porMap.has(key)) {
      const nombre =
        uid
          ? nombreMensajeroPorId(uid) || `Mensajero ${uid}`
          : 'Sin asignar';
      porMap.set(key, {
        userId: uid || null,
        nombre,
        entregados: 0,
        pedidos: [],
      });
    }
    const bucket = porMap.get(key);
    const estado = estadoPedidoParaHistorial(p);
    if (estado === 'entregado') bucket.entregados += 1;
    bucket.pedidos.push({
      id: Number(p.id),
      storageId: idAlmacenPedido(p),
      tiendaId: idTiendaPedido(p),
      nombre: String(p.nombre || '').trim(),
      estado,
      montoNequi: Number(p.montoNequi || 0),
      montoDaviplata: Number(p.montoDaviplata || 0),
      montoEfectivo: Number(p.montoEfectivo || 0),
      valor: estado === 'entregado' ? obtenerValorAReclamarPedido(p) : 0,
      pagaMensajero: estado === 'entregado' || (!!p.noEntregado && !!p.envioRecogido),
    });
  }
  const porMensajero = [...porMap.values()]
    .map((bucket) => {
      const resumenGuardado = metricasDesdePedidosHistorialCliente(bucket.pedidos);
      return {
        ...bucket,
        entregados: resumenGuardado.entregados,
        resumenGuardado,
      };
    })
    .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es'));

  return {
    fecha: String(fecha),
    tiendaId: tid,
    entregados: entregadosLista.length,
    devueltos: devueltosLista.length,
    sinEntregar: sinEntregarLista.length,
    pagadosNequi,
    recogidoTotal,
    recogidoEfectivo,
    recogidoNequi,
    recogidoDaviplata,
    pagadoMensajero,
    aEntregarTienda,
    porMensajero,
    actualizadoEn: Math.floor(Date.now() / 1000),
  };
}

function claveCacheHistorialEntregas() {
  const id = sesionUsuario && sesionUsuario.id != null ? String(sesionUsuario.id) : '0';
  return `${HISTORIAL_ENTREGAS_CACHE_KEY}_u${id}`;
}

function cargarHistorialEntregasCacheLocal() {
  try {
    const raw = localStorage.getItem(claveCacheHistorialEntregas());
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (_e) {
    return [];
  }
}

function guardarHistorialEntregasCacheLocal(dias) {
  try {
    localStorage.setItem(claveCacheHistorialEntregas(), JSON.stringify(Array.isArray(dias) ? dias : []));
  } catch (_e) {}
}

function metricasDesdePedidosHistorialCliente(pedidos) {
  const lista = Array.isArray(pedidos) ? pedidos : [];
  let entregados = 0;
  let devueltos = 0;
  let sinEntregar = 0;
  let pagadosNequi = 0;
  let recogidoTotal = 0;
  let recogidoEfectivo = 0;
  let recogidoNequi = 0;
  let recogidoDaviplata = 0;
  let pagos = 0;
  for (const p of lista) {
    if (!p) continue;
    if (p.estado === 'devuelto') devueltos += 1;
    else if (p.estado === 'sin_entregar') sinEntregar += 1;
    else entregados += 1;
    if (p.estado === 'entregado') {
      const tieneValor = p.valor != null && Number.isFinite(Number(p.valor));
      const valor = tieneValor
        ? Number(p.valor)
        : Number(p.montoNequi || 0) + Number(p.montoDaviplata || 0) + Number(p.montoEfectivo || 0);
      recogidoTotal += valor;
      recogidoEfectivo += Number(p.montoEfectivo || 0);
      recogidoNequi += Number(p.montoNequi || 0);
      recogidoDaviplata += Number(p.montoDaviplata || 0);
      if (Number(p.montoNequi || 0) > 0) pagadosNequi += 1;
    }
    const paga =
      p.pagaMensajero != null
        ? !!p.pagaMensajero
        : p.estado === 'entregado' || p.estado === 'devuelto';
    if (paga) pagos += 1;
  }
  const pagadoMensajero = pagos * TARIFA_PAGO_MENSAJERO;
  return {
    entregados,
    devueltos,
    sinEntregar,
    pagadosNequi,
    recogidoTotal,
    recogidoEfectivo,
    recogidoNequi,
    recogidoDaviplata,
    pagadoMensajero,
    aEntregarTienda: Math.max(recogidoTotal - pagadoMensajero, 0),
  };
}

function cargarRetencionHistorialLocal() {
  try {
    const n = Number(localStorage.getItem(HISTORIAL_RETENCION_CACHE_KEY));
    if (!Number.isFinite(n)) return HISTORIAL_RETENCION_DEFAULT_DIAS;
    return Math.max(0, Math.min(3650, Math.floor(n)));
  } catch (_e) {
    return HISTORIAL_RETENCION_DEFAULT_DIAS;
  }
}

function guardarRetencionHistorialLocal(dias) {
  try {
    localStorage.setItem(HISTORIAL_RETENCION_CACHE_KEY, String(Math.max(0, Math.floor(Number(dias) || 0))));
  } catch (_e) {}
}

function filtrarDiasHistorialPorRetencion(dias, retencionDias) {
  const n = Number(retencionDias);
  if (!Number.isFinite(n) || n <= 0) return Array.isArray(dias) ? dias : [];
  const hoy = new Date();
  hoy.setHours(12, 0, 0, 0);
  hoy.setDate(hoy.getDate() - Math.floor(n));
  const y = hoy.getFullYear();
  const m = String(hoy.getMonth() + 1).padStart(2, '0');
  const day = String(hoy.getDate()).padStart(2, '0');
  const limite = `${y}-${m}-${day}`;
  return (dias || []).filter((d) => d && String(d.fecha || '') >= limite);
}

function diaHistorialTieneDatos(d) {
  if (!d) return false;
  return (
    Number(d.entregados || 0) > 0 ||
    Number(d.devueltos || 0) > 0 ||
    Number(d.sinEntregar || 0) > 0 ||
    Number(d.pagadosNequi || 0) > 0 ||
    Number(d.recogidoTotal || 0) > 0 ||
    Number(d.recogidoEfectivo || 0) > 0 ||
    Number(d.recogidoNequi || 0) > 0 ||
    Number(d.recogidoDaviplata || 0) > 0 ||
    Number(d.pagadoMensajero || 0) > 0 ||
    Number(d.aEntregarTienda || 0) > 0 ||
    (Array.isArray(d.porMensajero) && d.porMensajero.length > 0)
  );
}

function idTiendaDiaHistorial(d) {
  return String((d && d.tiendaId) || TIENDA_DEFAULT_ID);
}

function claveDiaHistorial(d) {
  if (!d || !d.fecha) return '';
  return `${d.fecha}::${idTiendaDiaHistorial(d)}`;
}

function claveSnapHistorial(p) {
  if (!p || p.id == null) return '';
  const tid = String(p.tiendaId || TIENDA_DEFAULT_ID);
  return `${tid}::${Number(p.id)}`;
}

function fusionarHistorialVisibleMensajero(servidor, local) {
  const uid = sesionUsuario && sesionUsuario.id != null ? String(sesionUsuario.id) : '';
  const nombre = (sesionUsuario && sesionUsuario.username) || 'Tus entregas';
  const map = new Map();
  for (const d of servidor || []) {
    const key = claveDiaHistorial(d);
    if (key) map.set(key, d);
  }
  for (const d of local || []) {
    if (!d || !d.fecha || !diaHistorialTieneDatos(d)) continue;
    const key = claveDiaHistorial(d);
    const prev = map.get(key);
    const pedidosLocal = (d.porMensajero || []).flatMap((m) => m.pedidos || []);
    if (!prev) {
      const metricas = metricasDesdePedidosHistorialCliente(pedidosLocal);
      map.set(key, {
        ...d,
        tiendaId: idTiendaDiaHistorial(d),
        ...metricas,
        porMensajero: [
          {
            userId: uid || null,
            nombre,
            entregados: metricas.entregados,
            pedidos: pedidosLocal,
            resumenGuardado: metricas,
          },
        ],
      });
      continue;
    }
    const porId = new Map();
    for (const p of (prev.porMensajero || []).flatMap((m) => m.pedidos || [])) {
      const k = claveSnapHistorial(p);
      if (k) porId.set(k, p);
    }
    for (const p of pedidosLocal) {
      const k = claveSnapHistorial(p);
      if (k) porId.set(k, p);
    }
    const pedidos = [...porId.values()];
    const metricas = metricasDesdePedidosHistorialCliente(pedidos);
    map.set(key, {
      fecha: d.fecha,
      tiendaId: idTiendaDiaHistorial(d),
      ...metricas,
      porMensajero: [
        {
          userId: uid || null,
          nombre,
          entregados: metricas.entregados,
          pedidos,
          resumenGuardado: metricas,
        },
      ],
      actualizadoEn: Math.floor(Date.now() / 1000),
    });
  }
  return [...map.values()]
    .filter(diaHistorialTieneDatos)
    .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
}

function fusionarHistorialDias(guardados, desdePedidos) {
  const map = new Map();
  for (const d of guardados || []) {
    const key = claveDiaHistorial(d);
    if (key) map.set(key, { ...d, tiendaId: idTiendaDiaHistorial(d) });
  }
  for (const d of desdePedidos || []) {
    if (!d || !d.fecha) continue;
    const key = claveDiaHistorial(d);
    const prev = map.get(key);
    // No reemplazar un día guardado con datos por un resumen vacío.
    if (!diaHistorialTieneDatos(d) && prev && diaHistorialTieneDatos(prev)) continue;
    map.set(key, { ...d, tiendaId: idTiendaDiaHistorial(d) });
  }
  return [...map.values()]
    .filter(diaHistorialTieneDatos)
    .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
}

function reconstruirHistorialDesdePedidosActuales() {
  const vistos = new Set();
  const out = [];
  for (const p of pedidos) {
    if (!p || !p.fechaOperacion) continue;
    const fecha = String(p.fechaOperacion);
    const tid = idTiendaPedido(p);
    const key = `${fecha}::${tid}`;
    if (vistos.has(key)) continue;
    vistos.add(key);
    out.push(resumenHistorialDesdePedidosPorFecha(fecha, tid));
  }
  return out;
}

async function sincronizarHistorialPorFecha(fecha, tiendaId) {
  const tid = String(tiendaId || tiendaActivaId || TIENDA_DEFAULT_ID);
  if (!fecha || !appEstaOnline() || !getAuthToken()) {
    const local = filtrarDiasHistorialPorRetencion(
      fusionarHistorialDias(
        cargarHistorialEntregasCacheLocal(),
        reconstruirHistorialDesdePedidosActuales()
      ),
      cargarRetencionHistorialLocal()
    );
    guardarHistorialEntregasCacheLocal(local);
    return;
  }
  const dia = resumenHistorialDesdePedidosPorFecha(fecha, tid);
  try {
    await apiJson('/api/historial-entregas/dia', {
      method: 'POST',
      body: JSON.stringify({ dia }),
    });
    const local = filtrarDiasHistorialPorRetencion(
      fusionarHistorialDias(cargarHistorialEntregasCacheLocal(), [dia]),
      cargarRetencionHistorialLocal()
    );
    guardarHistorialEntregasCacheLocal(local);
  } catch (e) {
    console.error(e);
    const local = filtrarDiasHistorialPorRetencion(
      fusionarHistorialDias(
        cargarHistorialEntregasCacheLocal(),
        reconstruirHistorialDesdePedidosActuales()
      ),
      cargarRetencionHistorialLocal()
    );
    guardarHistorialEntregasCacheLocal(local);
  }
}

async function sincronizarHistorialDiaPedido(pedido) {
  if (!pedido) return;
  sellarFechaOperacionPedido(pedido);
  await sincronizarHistorialPorFecha(pedido.fechaOperacion, idTiendaPedido(pedido));
}

/** True si aún hay pedidos por entregar (pendientes o en ruta). */
function quedanPedidosActivosPorEntregar() {
  return pedidosVistaOperacion().some((p) => p && !p.entregado && !p.cancelado);
}

/**
 * Guarda el historial del día. Si era el último pedido activo, fuerza sync inmediato
 * de pedidos + reenvío del día (upsert; no reemplaza otros días del historial).
 */
async function persistirHistorialTrasCierrePedido(pedido) {
  if (!pedido) return;
  sellarFechaOperacionPedido(pedido);
  const esUltimo = !quedanPedidosActivosPorEntregar();
  await sincronizarHistorialPorFecha(pedido.fechaOperacion);
  if (!esUltimo) return;

  if (syncRemotoTimer) {
    clearTimeout(syncRemotoTimer);
    syncRemotoTimer = null;
  }
  try {
    if (sesionUsuario) {
      marcarPedidosSyncPendiente(true);
      await syncPedidosAlServidor();
    }
  } catch (e) {
    console.error(e);
  }

  // Reenviar solo el día actual (POST upsert). Nunca PUT de lista completa aquí:
  // un PUT incompleto borraba días anteriores (p. ej. el de ayer).
  await sincronizarHistorialPorFecha(pedido.fechaOperacion);
}

function guardarVistaAppSesionHistorialEntregas() {
  try {
    sessionStorage.setItem(VISTA_APP_SESSION_KEY, VISTA_APP_HISTORIAL_ENTREGAS);
  } catch (_e) {}
}

function vistaAppSesionEsHistorialEntregas() {
  try {
    return sessionStorage.getItem(VISTA_APP_SESSION_KEY) === VISTA_APP_HISTORIAL_ENTREGAS;
  } catch (_e) {
    return false;
  }
}

function htmlListaPedidosHistorial(pedidos) {
  const lista = Array.isArray(pedidos) ? pedidos : [];
  if (lista.length === 0) return '';
  const items = lista
    .map((p) => {
      const nom = p.nombre ? ` — ${escapeHtmlTexto(p.nombre)}` : '';
      return (
        `<li><span class="historial-pedido-id">#${escapeHtmlTexto(String(p.id))}</span>` +
        `${nom}` +
        ` <span class="historial-pedido-estado historial-pedido-estado--${escapeHtmlAttr(p.estado)}">${escapeHtmlTexto(etiquetaEstadoHistorial(p.estado))}</span></li>`
      );
    })
    .join('');
  return (
    `<div class="historial-mensajeros">` +
    `<h4 class="historial-mensajeros-titulo">Tus pedidos</h4>` +
    `<ul class="historial-mensajero-pedidos">${items}</ul>` +
    `</div>`
  );
}

function htmlBloquePorMensajeroHistorial(dia) {
  const lista = Array.isArray(dia.porMensajero) ? dia.porMensajero : [];
  if (lista.length === 0) {
    return '<p class="historial-mensajeros-vacio">Sin detalle de repartidores para este día.</p>';
  }
  return (
    `<div class="historial-mensajeros">` +
    `<h4 class="historial-mensajeros-titulo">Por repartidor</h4>` +
    lista
      .map((m) => {
        const pedidosHtml = (m.pedidos || [])
          .map((p) => {
            const nom = p.nombre ? ` — ${escapeHtmlTexto(p.nombre)}` : '';
            return (
              `<li><span class="historial-pedido-id">#${escapeHtmlTexto(String(p.id))}</span>` +
              `${nom}` +
              ` <span class="historial-pedido-estado historial-pedido-estado--${escapeHtmlAttr(p.estado)}">${escapeHtmlTexto(etiquetaEstadoHistorial(p.estado))}</span></li>`
            );
          })
          .join('');
        return (
          `<div class="historial-mensajero-card">` +
          `<p class="historial-mensajero-nombre">${uiIcon('bike')} ${escapeHtmlTexto(m.nombre || 'Sin asignar')}` +
          ` <span class="historial-mensajero-meta">${Number(m.entregados || 0)} entregado(s)</span></p>` +
          `<ul class="historial-mensajero-pedidos">${pedidosHtml || '<li>Sin pedidos</li>'}</ul>` +
          `</div>`
        );
      })
      .join('') +
    `</div>`
  );
}

function htmlTarjetaHistorialDia(dia) {
  const fmt = (n) => Number(n || 0).toLocaleString('es-CO');
  const nequi = Number(dia.recogidoNequi || 0);
  const davi = Number(dia.recogidoDaviplata || 0);
  return (
    `<article class="historial-dia-card">` +
    `<h3 class="historial-dia-fecha">${escapeHtmlTexto(formatearFechaHistorialEs(dia.fecha))}</h3>` +
    `<p class="historial-dia-fecha-iso">${escapeHtmlTexto(dia.fecha)}</p>` +
    `<div class="historial-dia-grid">` +
    `<div class="historial-dia-metric"><span class="historial-dia-metric-label">Entregados</span><strong>${fmt(dia.entregados)}</strong></div>` +
    `<div class="historial-dia-metric"><span class="historial-dia-metric-label">Devueltos</span><strong>${fmt(dia.devueltos)}</strong></div>` +
    `<div class="historial-dia-metric"><span class="historial-dia-metric-label">Sin entregar</span><strong>${fmt(dia.sinEntregar)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido total</span><strong>$${fmt(dia.recogidoTotal)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido en efectivo</span><strong>$${fmt(dia.recogidoEfectivo)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido por Nequi</span><strong>$${fmt(nequi)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido por Daviplata</span><strong>$${fmt(davi)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Pagado al mensajero</span><strong>$${fmt(dia.pagadoMensajero)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money historial-dia-metric--tienda"><span class="historial-dia-metric-label">A entregar a tienda</span><strong>$${fmt(
      dia.aEntregarTienda != null
        ? dia.aEntregarTienda
        : Math.max(Number(dia.recogidoTotal || 0) - Number(dia.pagadoMensajero || 0), 0)
    )}</strong></div>` +
    `</div>` +
    htmlBloquePorMensajeroHistorial(dia) +
    `</article>`
  );
}

function htmlTarjetaHistorialDiaPropio(dia) {
  const fmt = (n) => Number(n || 0).toLocaleString('es-CO');
  const nequi = Number(dia.recogidoNequi || 0);
  const davi = Number(dia.recogidoDaviplata || 0);
  const pedidos = (dia.porMensajero || []).flatMap((m) => m.pedidos || []);
  const aTienda =
    dia.aEntregarTienda != null
      ? dia.aEntregarTienda
      : Math.max(Number(dia.recogidoTotal || 0) - Number(dia.pagadoMensajero || 0), 0);
  return (
    `<article class="historial-dia-card">` +
    `<h3 class="historial-dia-fecha">${escapeHtmlTexto(formatearFechaHistorialEs(dia.fecha))}</h3>` +
    `<p class="historial-dia-fecha-iso">${escapeHtmlTexto(dia.fecha)}</p>` +
    `<div class="historial-dia-grid">` +
    `<div class="historial-dia-metric"><span class="historial-dia-metric-label">Entregados</span><strong>${fmt(dia.entregados)}</strong></div>` +
    `<div class="historial-dia-metric"><span class="historial-dia-metric-label">Devueltos</span><strong>${fmt(dia.devueltos)}</strong></div>` +
    `<div class="historial-dia-metric"><span class="historial-dia-metric-label">Sin entregar</span><strong>${fmt(dia.sinEntregar)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido total</span><strong>$${fmt(dia.recogidoTotal)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido en efectivo</span><strong>$${fmt(dia.recogidoEfectivo)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido por Nequi</span><strong>$${fmt(nequi)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Recogido por Daviplata</span><strong>$${fmt(davi)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money"><span class="historial-dia-metric-label">Tu pago</span><strong>$${fmt(dia.pagadoMensajero)}</strong></div>` +
    `<div class="historial-dia-metric historial-dia-metric--money historial-dia-metric--tienda"><span class="historial-dia-metric-label">A entregar a tienda</span><strong>$${fmt(aTienda)}</strong></div>` +
    `</div>` +
    htmlListaPedidosHistorial(pedidos) +
    `</article>`
  );
}

function aplicarEdicionRetencionHistorialPorRol() {
  const esAdmin = esSesionAdmin();
  const input = document.getElementById('historialRetencionDias');
  const btn = document.getElementById('btnGuardarRetencionHistorial');
  const label = document.querySelector('label[for="historialRetencionDias"]');
  const intro = document.getElementById('historialEntregasIntro');
  if (input) input.disabled = !esAdmin;
  if (btn) btn.hidden = !esAdmin;
  if (label) {
    label.textContent = esAdmin ? 'Conservar historial durante' : 'Tiempo de conservación';
  }
  if (intro) {
    intro.textContent = esAdmin
      ? 'Resumen por día, montos recogidos y qué pedidos entregó cada repartidor.'
      : 'Tu historial de entregas. Dura el mismo tiempo que configuró el administrador.';
  }
}

function pintarConfigRetencionHistorialUI(retencionDias) {
  aplicarEdicionRetencionHistorialPorRol();
  const input = document.getElementById('historialRetencionDias');
  if (input) input.value = String(retencionDias);
  const hint = document.getElementById('historialRetencionHint');
  if (!hint) return;
  const n = Number(retencionDias);
  const sinLimite = !Number.isFinite(n) || n <= 0;
  if (esSesionMensajero()) {
    hint.textContent = sinLimite
      ? 'El administrador definió no borrar el historial. El tuyo tampoco se borra.'
      : `El administrador conserva el historial ${n} día(s). El tuyo dura lo mismo y no puedes cambiarlo.`;
    return;
  }
  if (sinLimite) {
    hint.textContent = 'Sin límite: el historial no se borrará automáticamente.';
  } else {
    hint.textContent = `Los días con más de ${n} día(s) de antigüedad se eliminarán solos. Ese mismo plazo aplica al historial de cada repartidor.`;
  }
}

async function guardarRetencionHistorialDesdeUI() {
  const input = document.getElementById('historialRetencionDias');
  let n = Number(input && input.value);
  if (!Number.isFinite(n) || n < 0) n = HISTORIAL_RETENCION_DEFAULT_DIAS;
  n = Math.max(0, Math.min(3650, Math.floor(n)));
  guardarRetencionHistorialLocal(n);
  pintarConfigRetencionHistorialUI(n);
  try {
    if (appEstaOnline() && getAuthToken() && esSesionAdmin()) {
      const data = await apiJson('/api/historial-entregas/config', {
        method: 'PUT',
        body: JSON.stringify({ retencionDias: n }),
      });
      if (Array.isArray(data.dias)) {
        guardarHistorialEntregasCacheLocal(data.dias);
      }
      if (data.config && data.config.retencionDias != null) {
        guardarRetencionHistorialLocal(data.config.retencionDias);
        pintarConfigRetencionHistorialUI(data.config.retencionDias);
      }
    }
    mostrarToast('Tiempo de conservación del historial guardado', 'success');
    await refrescarHistorialEntregasUI({ omitirCargaConfig: true });
  } catch (e) {
    mostrarToast(String(e.message || e), 'error');
  }
}

async function refrescarHistorialEntregasUI(opts) {
  const host = document.getElementById('historialEntregasLista');
  if (!host) return;
  host.innerHTML = '<p class="historial-entregas-cargando">Cargando historial…</p>';
  if (!listaMensajerosCache.length && esSesionAdmin()) {
    try {
      await cargarMensajerosParaAsignacion();
    } catch (_e) {}
  }
  const sellados = asegurarFechasOperacionPedidosFinalizados();
  let guardados = cargarHistorialEntregasCacheLocal();
  let retencion = cargarRetencionHistorialLocal();
  let cargoDesdeServidor = false;
  try {
    if (appEstaOnline() && getAuthToken()) {
      const data = await apiJson('/api/historial-entregas', { method: 'GET' });
      if (Array.isArray(data.dias)) {
        guardados = data.dias;
        cargoDesdeServidor = true;
      }
      if (data.config && data.config.retencionDias != null) {
        retencion = Number(data.config.retencionDias);
        guardarRetencionHistorialLocal(retencion);
      }
    }
  } catch (e) {
    console.error(e);
  }
  if (!opts || !opts.omitirCargaConfig) {
    pintarConfigRetencionHistorialUI(retencion);
  }
  // Actualizar solo días presentes en pedidos actuales; conservar el resto del servidor/caché.
  const desdePedidos = reconstruirHistorialDesdePedidosActuales();
  const vistaMensajero = esSesionMensajero();
  let fusion = filtrarDiasHistorialPorRetencion(
    vistaMensajero
      ? fusionarHistorialVisibleMensajero(guardados, desdePedidos)
      : fusionarHistorialDias(guardados, desdePedidos),
    retencion
  );
  guardarHistorialEntregasCacheLocal(fusion);
  // El repartidor solo consulta: no reescribe el historial de la tienda.
  // Solo el admin sincroniza la lista completa si pudo leer el historial remoto.
  if (!vistaMensajero && cargoDesdeServidor && appEstaOnline() && getAuthToken() && esSesionAdmin()) {
    try {
      const dataPut = await apiJson('/api/historial-entregas', {
        method: 'PUT',
        body: JSON.stringify({ dias: fusion }),
      });
      if (Array.isArray(dataPut.dias)) {
        fusion = dataPut.dias;
        guardarHistorialEntregasCacheLocal(fusion);
      }
    } catch (e) {
      console.error(e);
    }
  } else if (!vistaMensajero && desdePedidos.length > 0 && appEstaOnline() && getAuthToken()) {
    // Sin GET exitoso: al menos upsert de los días reconstruidos (no borra otros).
    for (const dia of desdePedidos) {
      try {
        await apiJson('/api/historial-entregas/dia', {
          method: 'POST',
          body: JSON.stringify({ dia }),
        });
      } catch (e) {
        console.error(e);
      }
    }
  }
  if (sellados > 0) {
    mostrarToast(
      `${sellados} pedido(s) finalizado(s) sin fecha de historial se asignaron a hoy.`,
      'info',
      6000
    );
  }
  const tidVista = String(tiendaActivaId || TIENDA_DEFAULT_ID);
  const fusionTienda = fusion.filter((d) => idTiendaDiaHistorial(d) === tidVista);
  if (fusionTienda.length === 0) {
    host.innerHTML = vistaMensajero
      ? '<p class="historial-entregas-vacio">Aún no tienes días en el historial de esta tienda. Cuando cierres una entrega, aparecerá aquí durante el tiempo que definió el administrador.</p>'
      : '<p class="historial-entregas-vacio">Aún no hay días registrados en esta tienda. Solo entran pedidos ya entregados, devueltos o sin entregar (no los pendientes ni en ruta). Al finalizar uno, aparecerá aquí.</p>';
    return;
  }
  host.innerHTML = fusionTienda
    .map((d) => (vistaMensajero ? htmlTarjetaHistorialDiaPropio(d) : htmlTarjetaHistorialDia(d)))
    .join('');
}

async function mostrarUiPaginaHistorialEntregas() {
  const page = document.getElementById('pageHistorialEntregas');
  const principal = document.getElementById('appVistaPrincipal');
  const pageUsuarios = document.getElementById('pageUsuariosRoles');
  if (pageUsuarios) {
    pageUsuarios.style.display = 'none';
    pageUsuarios.setAttribute('aria-hidden', 'true');
  }
  if (principal) {
    principal.style.display = 'none';
    principal.setAttribute('aria-hidden', 'true');
  }
  if (page) {
    page.style.display = 'block';
    page.removeAttribute('aria-hidden');
  }
  pintarConfigRetencionHistorialUI(cargarRetencionHistorialLocal());
  await refrescarHistorialEntregasUI();
  scrollToTopApp();
}

async function abrirPaginaHistorialEntregas() {
  cerrarMenuUsuario();
  if (!esSesionAdmin() && !esSesionMensajero()) return;
  guardarVistaAppSesionHistorialEntregas();
  await mostrarUiPaginaHistorialEntregas();
}

function cerrarPaginaHistorialEntregas() {
  limpiarVistaAppSesion();
  const page = document.getElementById('pageHistorialEntregas');
  const principal = document.getElementById('appVistaPrincipal');
  if (page) {
    page.style.display = 'none';
    page.setAttribute('aria-hidden', 'true');
  }
  if (principal) {
    principal.style.display = '';
    principal.removeAttribute('aria-hidden');
  }
  scrollToTopApp();
}

async function iniciarFlujoAuth() {
  const pa = document.getElementById('pantallaAuth');
  const main = document.getElementById('mainApp');
  const errGlobal = document.getElementById('authErrorGlobal');
  if (errGlobal) errGlobal.textContent = '';

  const params = new URLSearchParams(window.location.search);
  const enVistaResetUrl = !!params.get('reset');
  const token = getAuthToken();

  /* Con sesión guardada: validar antes de mostrar login (evita parpadeo al recargar).
     Nunca borrar el token aquí: la sesión solo se cierra con el botón Salir. */
  if (token && !enVistaResetUrl) {
    const entroLocal = await entrarConSesionLocalSiHayToken(token);
    if (entroLocal) {
      void validarSesionEnSegundoPlano(token);
      return;
    }
    try {
      const me = await apiJson('/api/me', { method: 'GET' });
      migrarTokenLegacySiHaceFalta(me.user.id);
      setAuthToken(token, me.user.id);
      await entrarAppConSesion(me.user);
      return;
    } catch (_e) {
      /* Token presente pero ilegible: no limpiar; mostrar login y reintentar luego. */
    }
  }

  document.documentElement.classList.add('auth-layout');
  document.body.classList.add('auth-layout');
  if (main) main.style.display = 'none';
  /* No mostrar #pantallaAuth hasta aplicar la pestaña correcta (evita ver “Iniciar sesión” y luego “Registro”). */

  let status;
  try {
    const r = await apiFetch('/api/auth/status');
    status = await r.json();
  } catch (_e) {
    if (errGlobal) {
      errGlobal.textContent =
        'No se pudo contactar el servidor. Ejecuta en la carpeta del proyecto: npm install y npm start. Luego abre http://localhost:3847 en el navegador.';
    }
    if (pa) pa.style.display = 'flex';
    return;
  }

  authHayUsuarios = !!status.hasUsers;
  actualizarTextosRegistroAuth();

  const enVistaReset = inicializarVistaResetDesdeUrl();
  if (!enVistaReset) {
    if (authHayUsuarios) {
      let tabGuardada = null;
      try {
        tabGuardada = sessionStorage.getItem(AUTH_TAB_SESSION_KEY);
      } catch (_e) {}
      if (tabGuardada === 'registro' || tabGuardada === 'login') {
        switchAuthTab(tabGuardada);
      } else {
        switchAuthTab('login');
      }
    } else {
      switchAuthTab('registro');
    }
  }

  if (pa) pa.style.display = 'flex';

  if (!window.__authFlujoInicializado) {
    window.__authFlujoInicializado = true;
    const tabLogin = document.getElementById('authTabLogin');
    const tabReg = document.getElementById('authTabRegistro');
    if (tabLogin) tabLogin.addEventListener('click', () => switchAuthTab('login'));
    if (tabReg) tabReg.addEventListener('click', () => switchAuthTab('registro'));
    const fl = document.getElementById('formLogin');
    if (fl) fl.addEventListener('submit', onSubmitLogin);
    configurarMostrarContrasenaLogin();
    const fr = document.getElementById('formRegistro');
    if (fr) fr.addEventListener('submit', onSubmitRegistro);
    document.getElementById('btnRecuperarClave')?.addEventListener('click', () => abrirModalRecuperarClave());
    document.getElementById('btnCerrarModalRecuperar')?.addEventListener('click', () => cerrarModalRecuperarClave());
    document.getElementById('btnComprobarCorreoRecuperar')?.addEventListener('click', () => {
      void comprobarCorreoParaRecuperacion();
    });
    document.getElementById('btnModalActualizarPass')?.addEventListener('click', () => {
      void solicitarTokenRecuperacionDesdeModal();
    });
    document.getElementById('btnModalRecuperarOtraCuenta')?.addEventListener('click', () => {
      volverModalRecuperarAOtroCorreo();
    });
    document.getElementById('btnModalGuardarNuevaPass')?.addEventListener('click', () => {
      void guardarNuevaContrasenaModalRecuperar();
    });
    document.getElementById('btnModalCancelarNuevaPass')?.addEventListener('click', () => {
      cancelarFormNuevaPassModalRecuperar();
    });
    document.getElementById('btnGuardarResetPass')?.addEventListener('click', () => {
      void guardarNuevaContrasenaDesdeReset();
    });
    document.getElementById('btnCancelarReset')?.addEventListener('click', () => cancelarVistaResetPassword());
    const modalRec = document.getElementById('modalRecuperarClave');
    if (modalRec) {
      modalRec.addEventListener('click', (e) => {
        if (e.target === modalRec) cerrarModalRecuperarClave();
      });
    }
  }
}

async function validarSesionEnSegundoPlano(token) {
  if (!token || !appEstaOnline()) return;
  try {
    const me = await apiJson('/api/me', { method: 'GET' });
    if (!me || !me.user) return;
    const tabId = getAuthTabUserId();
    if (tabId && String(me.user.id) !== String(tabId)) return;
    migrarTokenLegacySiHaceFalta(me.user.id);
    setAuthToken(token, me.user.id);
    if (sesionUsuario && String(sesionUsuario.id) === String(me.user.id)) {
      sesionUsuario = { ...sesionUsuario, ...me.user };
      guardarSesionUsuarioCache(sesionUsuario);
      actualizarTextoCabeceraUsuario();
      aplicarVisibilidadPorRol();
      return;
    }
    if (!sesionUsuario) await entrarAppConSesion(me.user);
  } catch (_e) {}
}

function sincronizarSesionDesdeOtraPestana() {
  if (!sesionUsuario) return;
  const token = getAuthToken();
  if (!token) {
    /* Solo si se borró el token de ESTA pestaña. */
    cerrarSesionApp();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void cargarLeaflet().catch(() => {});
  configurarSoporteOfflineApp();
  configurarRetornoNotificarClientePorteria();
  window.addEventListener('storage', (ev) => {
    if (
      ev.key === AUTH_ACTIVE_USER_KEY ||
      ev.key === AUTH_USER_ID_KEY ||
      ev.key === AUTH_TOKEN_LEGACY_KEY ||
      (ev.key && String(ev.key).startsWith('deliveryAuthToken_'))
    ) {
      sincronizarSesionDesdeOtraPestana();
    }
  });
  void iniciarFlujoAuth();
});
