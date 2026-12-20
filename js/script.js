/* FarmaSUS — script.js
   Utilidades, estado, regras de decisão, renderização, navegação e eventos.
   Depende do api.js (CONFIG, gerarMock, chamar, aplicarPayload, carregarPainel). */

/* ======================= Utilidades ======================= */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf = new Intl.NumberFormat('pt-BR');
const fmtN = n => nf.format(Math.round(n));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sum = a => a.reduce((x, y) => x + y, 0);
const MESES = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
const dt = i => new Date(i + 'T00:00:00Z');
const isoD = d => d.toISOString().slice(0, 10);
const addDias = (i, n) => { const d = dt(i); d.setUTCDate(d.getUTCDate() + n); return isoD(d); };
const diffDias = (a, b) => Math.round((dt(b) - dt(a)) / 86400000);
const fmtData = i => { const [y, m, d] = i.split('-'); return `${d}/${m}/${y}`; };
const fmtMesAno = i => { const [y, m] = i.split('-'); return `${m}/${y}`; };
const fmtDias = d => d >= 9000 ? '—' : d < 1 ? 'menos de 1 dia' : d < 10 ? `${d.toFixed(1).replace('.', ',')} dias` : `${Math.round(d)} dias`;

/* ======================= Estado ======================= */
const S = {
  view: 'visao', iniciado: false, data: '', meds: [], unidades: [], estoques: [], central: {}, historico: {},
  despachos: [], edits: {}, linhas: [], uStats: {}, medMap: {}, unMap: {},
  filtro: 'pendentes', busca: '', tipoFiltro: 'todos', sazMed: null, chart: null, _ops: []
};

/* ======================= Motor de decisão (Onde, Quando, Quanto) ======================= */
const mesIdx = () => Number(S.data.slice(5, 7)) - 1;
const getEst = (uid, mid) => S.estoques.find(e => e.unidadeId === uid && e.medId === mid);

function calcular() {
  const C = CONFIG, m = mesIdx();
  const linhas = S.estoques.map(e => {
    const med = S.medMap[e.medId], un = S.unMap[e.unidadeId];
    const fator = med.saz[m];
    const consumo = e.consumoBase * fator;
    const dias = consumo > 0 ? e.qtd / consumo : 9999;
    let status = 'normal', motivo = 'Estoque seguro';
    if (dias <= C.LIMITE_ENVIO_HOJE_DIAS) { status = 'hoje'; motivo = 'O estoque acaba antes da próxima entrega'; }
    else if (dias <= C.LIMITE_ATENCAO_DIAS) { status = 'atencao'; motivo = fator >= C.FATOR_ALTA_DEMANDA ? 'Alta demanda sazonal' : 'Estoque baixo'; }
    else if (fator >= C.FATOR_ALTA_DEMANDA && dias <= C.LIMITE_ALTA_DEMANDA_DIAS) { status = 'atencao'; motivo = 'Alta demanda sazonal'; }
    const need = status === 'normal' ? 0 : Math.max(0, Math.ceil((consumo * C.DIAS_COBERTURA_ALVO - e.qtd) / med.passo) * med.passo);
    return { key: e.unidadeId + '|' + e.medId, un, med, e, qtd: e.qtd, semEstoque: e.qtd <= 0, consumo, fator, dias, status, motivo, need, sugestao: 0, parcial: false,
             validade: e.validade, lote: e.lote, diasVal: diffDias(S.data, e.validade) };
  });
  linhas.sort((a, b) => (b.semEstoque - a.semEstoque) || (a.dias - b.dias)); // sem estoque primeiro, depois quem acaba mais rápido
  // Distribui o saldo da central pelos mais urgentes primeiro
  const disp = {}; Object.keys(S.central).forEach(k => disp[k] = S.central[k].saldo);
  linhas.forEach(l => {
    if (l.status === 'normal') return;
    const d = disp[l.med.id] ?? 0;
    const q = Math.min(l.need, Math.floor(d / l.med.passo) * l.med.passo);
    l.sugestao = q; l.parcial = q < l.need; disp[l.med.id] = d - q;
  });
  S.linhas = linhas;

  // Resumo por unidade
  S.uStats = {};
  S.unidades.forEach(u => S.uStats[u.id] = { hoje: 0, atencao: 0, normal: 0, pior: 'normal', menor: null, venc: [] });
  linhas.forEach(l => {
    const s = S.uStats[l.un.id];
    s[l.status]++;
    if (!s.menor || l.dias < s.menor.dias) s.menor = l;
    if (l.diasVal <= CONFIG.DIAS_ALERTA_VALIDADE) s.venc.push(l);
  });
  Object.values(S.uStats).forEach(s => { s.pior = s.hoje ? 'hoje' : s.atencao ? 'atencao' : 'normal'; s.venc.sort((a, b) => a.diasVal - b.diasVal); });
}
const qtdFinal = l => S.edits[l.key] !== undefined ? S.edits[l.key] : l.sugestao;

function oportunidades() {
  const C = CONFIG, doadores = {};
  S.linhas.forEach(l => {
    const manter = l.consumo * C.DIAS_MANTER_DOADOR;
    const venc = l.diasVal <= C.DIAS_ALERTA_VALIDADE && l.diasVal >= 0;
    if ((l.dias >= C.DIAS_SOBRA || (venc && l.dias >= 35)) && l.qtd > manter) {
      const ex = Math.floor((l.qtd - manter) / l.med.passo) * l.med.passo;
      if (ex >= l.med.passo) (doadores[l.med.id] ??= []).push({ l, ex, venc });
    }
  });
  const out = [];
  S.linhas.filter(l => l.status !== 'normal').forEach(rec => {
    const ds = doadores[rec.med.id]; if (!ds) return;
    ds.sort((a, b) => (b.venc - a.venc) || (b.ex - a.ex));
    const d = ds.find(x => x.ex > 0 && x.l.un.id !== rec.un.id); if (!d) return;
    const q = Math.floor(Math.min(rec.need, d.ex) / rec.med.passo) * rec.med.passo;
    if (q < rec.med.passo) return;
    d.ex -= q; out.push({ med: rec.med, orig: d.l, dest: rec, qtd: q, venc: d.venc });
  });
  return out;
}

/* ======================= Ações ======================= */
function setBusy(id, busy) { const b = $('#' + id); if (!b) return; b.disabled = busy; b.classList.toggle('opacity-60', busy); b.classList.toggle('pointer-events-none', busy); }

async function atualizar() {
  setBusy('btn-atualizar', true);
  try {
    if (CONFIG.USAR_MOCK) await sleep(300);
    await carregarPainel(); renderAll();
    toast('Dados atualizados às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), 'ok');
  } catch (e) { toast('Não foi possível atualizar: ' + e.message, 'error'); }
  setBusy('btn-atualizar', false);
}

function simularDias(n) {
  for (let i = 0; i < n; i++) {
    const m = mesIdx();
    S.estoques.forEach(e => { e.qtd = Math.max(0, e.qtd - e.consumoBase * S.medMap[e.medId].saz[m]); });
    S.data = addDias(S.data, 1);
  }
}
async function irParaData(alvo) {
  const inp = $('#data-input'), max = addDias(S.dataBase, 365);
  if (!alvo || alvo === S.data) { renderCabecalho(); return; }
  if (alvo < S.dataBase || alvo > max) { toast(`Escolha uma data entre ${fmtData(S.dataBase)} e ${fmtData(max)}.`, 'warn'); renderCabecalho(); return; }
  inp.disabled = true;
  try {
    const antes = S.linhas.filter(l => l.status === 'hoje').length;
    if (CONFIG.USAR_MOCK) {
      if (alvo < S.data) {
        if (S.despachos.length && !await confirmar({ titulo: 'Voltar no tempo?', texto: 'Ao escolher uma data anterior, a simulação é refeita a partir de ' + fmtData(S.dataBase) + ' e os despachos registrados serão descartados.', ok: 'Voltar' })) { inp.disabled = false; renderCabecalho(); return; }
        S.estoques = JSON.parse(JSON.stringify(S.base.estoques)); S.central = JSON.parse(JSON.stringify(S.base.central));
        S.despachos = []; S.edits = {}; S.data = S.dataBase;
      }
      await sleep(200);
      simularDias(diffDias(S.data, alvo));
    } else {
      await chamar(CONFIG.URL_POST_AVANCAR, { method: 'POST', body: { data_simulada: S.data, data_destino: alvo, dias: diffDias(S.data, alvo) } });
      await carregarPainel();
    }
    renderAll();
    const depois = S.linhas.filter(l => l.status === 'hoje').length;
    toast(`Projeção para ${fmtData(S.data)}: consumo do período abatido do estoque (sem novos envios).` + (depois > antes ? ` ${depois - antes} novo(s) item(ns) em "Envio Imediato".` : ''), depois > antes ? 'warn' : 'ok');
  } catch (e) { toast('Falha ao mudar a data: ' + e.message, 'error'); renderCabecalho(); }
  inp.disabled = false;
}

async function despachar(itens) {
  itens = itens.filter(i => i.qtd > 0);
  if (!itens.length) { toast('Informe uma quantidade maior que zero para enviar.', 'warn'); return false; }
  const tot = {}; itens.forEach(i => tot[i.medId] = (tot[i.medId] || 0) + i.qtd);
  for (const m in tot) {
    const disp = S.central[m]?.saldo || 0;
    if (tot[m] > disp) { toast(`Saldo insuficiente de ${S.medMap[m].nome} na central. Disponível: ${fmtN(disp)}, solicitado: ${fmtN(tot[m])}.`, 'error'); return false; }
  }
  try {
    if (CONFIG.USAR_MOCK) {
      await sleep(250);
      itens.forEach(i => {
        S.central[i.medId].saldo -= i.qtd;
        const e = getEst(i.unidadeId, i.medId); e.qtd += i.qtd;
        S.despachos.unshift({ data: S.data, tipo: 'envio', medicamento: S.medMap[i.medId].nome, origem: 'Distribuidora Central', destino: S.unMap[i.unidadeId].nome, quantidade: i.qtd });
      });
    } else {
      await chamar(CONFIG.URL_POST_DESPACHO, { method: 'POST', body: { tipo: 'envio', data_simulada: S.data, itens: itens.map(i => ({ unidade_id: i.unidadeId, medicamento_id: i.medId, quantidade: i.qtd })) } });
      await carregarPainel();
    }
    itens.forEach(i => delete S.edits[i.unidadeId + '|' + i.medId]);
    renderAll();
    const un = new Set(itens.map(i => i.unidadeId)).size;
    toast(itens.length === 1 ? `Envio de ${fmtN(itens[0].qtd)} ${S.medMap[itens[0].medId].un} de ${S.medMap[itens[0].medId].nome} para ${S.unMap[itens[0].unidadeId].nome} registrado.` : `${itens.length} remessas para ${un} unidade(s) registradas.`, 'ok');
    return true;
  } catch (e) { toast('Falha ao registrar o envio: ' + e.message, 'error'); return false; }
}

async function transferir(medId, origId, destId, qtd) {
  try {
    if (CONFIG.USAR_MOCK) {
      await sleep(250);
      const o = getEst(origId, medId), d = getEst(destId, medId);
      o.qtd -= qtd; d.qtd += qtd;
      if (o.validade < d.validade) { d.validade = o.validade; d.lote = o.lote; }
      S.despachos.unshift({ data: S.data, tipo: 'transferencia', medicamento: S.medMap[medId].nome, origem: S.unMap[origId].nome, destino: S.unMap[destId].nome, quantidade: qtd });
    } else {
      await chamar(CONFIG.URL_POST_DESPACHO, { method: 'POST', body: { tipo: 'transferencia', data_simulada: S.data, medicamento_id: medId, origem_id: origId, destino_id: destId, quantidade: qtd } });
      await carregarPainel();
    }
    renderAll(); fecharModal();
    toast(`Transferência de ${fmtN(qtd)} ${S.medMap[medId].un} de ${S.medMap[medId].nome} registrada.`, 'ok');
  } catch (e) { toast('Falha ao transferir: ' + e.message, 'error'); }
}

function reiniciar() { S.iniciado = false; S.despachos = []; carregarPainel().then(() => { renderAll(); toast('Simulação reiniciada.', 'ok'); }); }

/* ======================= Componentes visuais ======================= */
const BADGE = {
  hoje:    { t: 'Enviar Hoje', c: 'bg-red-50 text-red-700 ring-red-200',       d: 'bg-red-500' },
  atencao: { t: 'Atenção',     c: 'bg-amber-50 text-amber-700 ring-amber-200', d: 'bg-amber-500' },
  normal:  { t: 'Normal',      c: 'bg-emerald-50 text-emerald-700 ring-emerald-200', d: 'bg-emerald-500' }
};
const ROTULO_VISAO = { hoje: 'Envio Imediato', atencao: 'Estoque Baixo', normal: 'Abastecimento Normal' };
const badge = (s, txt) => `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ring-1 ${BADGE[s].c}"><span class="h-1.5 w-1.5 rounded-full ${BADGE[s].d}"></span>${txt || BADGE[s].t}</span>`;
const TIPO_COR = { 'UBS': 'bg-teal-50 text-teal-700', 'Policlínica': 'bg-sky-50 text-sky-700', 'Hospital': 'bg-indigo-50 text-indigo-700', 'Almoxarifado Regional': 'bg-violet-50 text-violet-700' };
const tipoChip = t => `<span class="px-2 py-0.5 rounded-md text-[11px] font-semibold ${TIPO_COR[t] || 'bg-slate-100 text-slate-600'}">${esc(t)}</span>`;
const corDias = d => d <= CONFIG.LIMITE_ENVIO_HOJE_DIAS ? 'text-red-600' : d <= CONFIG.LIMITE_ATENCAO_DIAS ? 'text-amber-600' : 'text-emerald-600';
const validadeTxt = l => l.diasVal < 0 ? `<span class="text-red-600 font-semibold">Vencido em ${fmtData(l.validade)}</span>` : l.diasVal <= CONFIG.DIAS_ALERTA_VALIDADE ? `<span class="text-red-600 font-semibold">Vence em ${l.diasVal} dia(s) · ${fmtData(l.validade)}</span>` : `Val. ${fmtMesAno(l.validade)}`;

function toast(msg, tipo = 'ok') {
  const cor = { ok: 'border-emerald-300 bg-emerald-50 text-emerald-900', warn: 'border-amber-300 bg-amber-50 text-amber-900', error: 'border-red-300 bg-red-50 text-red-900' }[tipo];
  const el = document.createElement('div');
  el.className = `border rounded-xl px-4 py-3 text-sm shadow-lg ${cor}`; el.textContent = msg;
  $('#toasts').appendChild(el); setTimeout(() => el.remove(), 5000);
}
function abrirModal(html, largura = 'max-w-lg') { const b = $('#modal-box'); b.className = `relative bg-white rounded-2xl shadow-2xl w-full ${largura} max-h-[90vh] overflow-auto thin-scroll`; b.innerHTML = html; $('#modal').classList.remove('hidden'); $('#modal').classList.add('flex'); }
function fecharModal() { $('#modal').classList.add('hidden'); $('#modal').classList.remove('flex'); }
function confirmar({ titulo, texto, ok = 'Confirmar' }) {
  return new Promise(res => {
    abrirModal(`<div class="p-6"><h3 class="text-lg font-semibold text-slate-900">${esc(titulo)}</h3><p class="mt-2 text-sm text-slate-600">${texto}</p>
      <div class="mt-6 flex justify-end gap-2"><button id="cf-no" class="px-4 py-2 rounded-lg text-sm font-semibold ring-1 ring-slate-200 hover:bg-slate-50">Cancelar</button>
      <button id="cf-ok" class="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-600 hover:bg-brand-700 text-white">${esc(ok)}</button></div></div>`);
    $('#cf-no').onclick = () => { fecharModal(); res(false); };
    $('#cf-ok').onclick = () => { fecharModal(); res(true); };
  });
}

/* ======================= Renderização ======================= */
function renderAll() { calcular(); renderCabecalho(); renderKPIs(); renderView(); alertaVerificar().then(alertaNotificar); }

function renderCabecalho() {
  const wd = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' }).format(dt(S.data));
  const di = $('#data-input'); di.min = S.dataBase; di.max = addDias(S.dataBase, 365); di.value = S.data;
  $('#data-sim').textContent = wd;
  $('#modo-badge').innerHTML = CONFIG.USAR_MOCK ? '<span class="h-2 w-2 rounded-full bg-amber-500"></span>Modo demonstração' : '<span class="h-2 w-2 rounded-full bg-emerald-500"></span>Conectado ao n8n';
  $('#btn-reiniciar').classList.toggle('hidden', !CONFIG.USAR_MOCK);
}

function kpi({ titulo, valor, sub, cor, icone }) {
  return `<div class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex items-start gap-4">
    <div class="h-11 w-11 rounded-xl grid place-items-center shrink-0 ${cor}"><svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${icone}</svg></div>
    <div class="min-w-0"><p class="text-sm font-medium text-slate-500">${titulo}</p><p class="text-3xl font-bold text-slate-900 leading-tight">${valor}</p><p class="text-xs text-slate-500 mt-0.5">${sub}</p></div></div>`;
}
function renderKPIs() {
  // Conta unidades distintas que aparecem na tabela com cada "Situação" (uma unidade pode ter itens em mais de uma situação)
  const unPor = s => new Set(S.linhas.filter(l => l.status === s).map(l => l.un.id)).size;
  const nHoje = unPor('hoje'), nAt = unPor('atencao'), nOk = unPor('normal');
  $('#kpis').innerHTML =
    kpi({ titulo: 'Envio Imediato', valor: nHoje, sub: `unidades de saúde que precisam de envio hoje`, cor: 'bg-red-50 text-red-600', icone: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"/>' }) +
    kpi({ titulo: 'Estoque Baixo', valor: nAt, sub: `unidades de saúde em atenção devido a alta demanda`, cor: 'bg-amber-50 text-amber-600', icone: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>' }) +
    kpi({ titulo: 'Abastecimento Normal', valor: nOk, sub: `unidades de saúde com estoque seguro`, cor: 'bg-emerald-50 text-emerald-600', icone: '<path d="M20 6L9 17l-5-5"/>' });
}

function renderView() {
  const fn = { visao: renderVisao, plano: renderPlano, saz: renderSaz, unidades: renderUnidades }[S.view]; fn();
}

/* ---- Visão Geral ---- */
function linhasFiltradas() {
  const q = S.busca.trim().toLowerCase();
  return S.linhas.filter(l => {
    if (S.filtro === 'pendentes' && l.status === 'normal') return false;
    if (['hoje', 'atencao', 'normal'].includes(S.filtro) && l.status !== S.filtro) return false;
    return !q || (l.un.nome + ' ' + l.med.nome).toLowerCase().includes(q);
  });
}
function renderTabela() {
  const ls = linhasFiltradas();
  $('#tbody').innerHTML = ls.length ? ls.map(l => {
    const q = qtdFinal(l);
    return `<tr class="${l.status === 'hoje' ? 'bg-red-50/40' : ''} hover:bg-slate-50/80">
      <td class="px-4 py-3 whitespace-nowrap" title="${esc(l.motivo)}">${badge(l.status, ROTULO_VISAO[l.status])}</td>
      <td class="px-4 py-3"><div class="font-medium text-slate-900">${esc(l.un.nome)}</div><div class="mt-0.5 flex items-center gap-2">${tipoChip(l.un.tipo)}<span class="text-xs text-slate-400">${esc(l.un.regiao || '')}</span></div></td>
      <td class="px-4 py-3"><div class="font-medium text-slate-900">${esc(l.med.nome)}</div><div class="text-xs text-slate-500 mt-0.5">${validadeTxt(l)} · lote ${esc(l.lote)}</div></td>
      <td class="px-4 py-3 text-right tabular-nums">${fmtN(l.qtd)} <span class="text-xs text-slate-400">${esc(l.med.un)}</span></td>
      <td class="px-4 py-3 text-right tabular-nums">${l.consumo < 10 ? l.consumo.toFixed(1).replace('.', ',') : fmtN(l.consumo)}
        ${l.fator >= CONFIG.FATOR_ALTA_DEMANDA ? `<div class="text-[11px] font-semibold text-amber-600">▲ +${Math.round((l.fator - 1) * 100)}% sazonal</div>` : l.fator <= 0.8 ? `<div class="text-[11px] font-semibold text-sky-600">▼ ${Math.round((l.fator - 1) * 100)}% sazonal</div>` : ''}</td>
      <td class="px-4 py-3 whitespace-nowrap">${l.semEstoque ? '<span class="font-semibold text-red-600">Sem estoque</span>' : `<span class="font-semibold tabular-nums ${corDias(l.dias)}">${fmtDias(l.dias)}</span>`}</td>
      <td class="px-4 py-3">
        <div class="flex items-center gap-2"><input type="number" min="0" step="${l.med.passo}" value="${q}" data-key="${esc(l.key)}" class="qtd-input w-28 px-2.5 py-1.5 text-sm rounded-lg ring-1 ring-slate-200 focus:ring-2 focus:ring-brand-500 outline-none tabular-nums"><span class="text-xs text-slate-400">${esc(l.med.un)}</span></div>
        ${l.parcial ? `<div class="text-[11px] text-amber-600 mt-1">Saldo da central limita o envio (ideal: ${fmtN(l.need)})</div>` : ''}
      </td>
      <td class="px-4 py-3 text-center"><button data-act="enviar" data-key="${esc(l.key)}" ${q > 0 ? '' : 'disabled'} class="btn-enviar px-3.5 py-1.5 rounded-lg text-sm font-semibold bg-brand-600 hover:bg-brand-700 text-white disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed transition">Enviar</button></td>
    </tr>`;
  }).join('') : `<tr><td colspan="8" class="px-4 py-12 text-center text-slate-500">Nenhum item encontrado para este filtro.</td></tr>`;
  atualizarBotaoAprovar();
  $('#tabela-rodape').textContent = `${ls.length} item(ns) exibido(s) de ${S.linhas.length} · ordenados pelo menor tempo até acabar o estoque`;

  $('#despachos-lista').innerHTML = S.despachos.length ? S.despachos.slice(0, 7).map(d => `<div class="flex gap-3 text-sm"><div class="mt-0.5 h-8 w-8 rounded-lg grid place-items-center shrink-0 ${d.tipo === 'envio' ? 'bg-brand-50 text-brand-600' : 'bg-violet-50 text-violet-600'}"><svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d.tipo === 'envio' ? '<path d="M5 12h14M13 6l6 6-6 6"/>' : '<path d="M7 7h13M16 3l4 4-4 4M17 17H4M8 13l-4 4 4 4"/>'}</svg></div>
    <div class="min-w-0"><div class="font-medium text-slate-800 truncate">${fmtN(d.quantidade)} × ${esc(d.medicamento)}</div><div class="text-xs text-slate-500 truncate">${esc(d.origem)} → ${esc(d.destino)} · ${fmtData(d.data)}</div></div></div>`).join('')
    : '<p class="text-sm text-slate-400">Nenhum despacho registrado ainda. Use o botão "Enviar" na tabela.</p>';
}
function atualizarBotaoAprovar() {
  const itens = linhasFiltradas().filter(l => l.status !== 'normal' && qtdFinal(l) > 0);
  const b = $('#btn-aprovar'); b.disabled = !itens.length;
  b.textContent = itens.length ? `Aprovar e Enviar Todos (${itens.length})` : 'Aprovar e Enviar Todos';
}

/* ---- Plano de Distribuição ---- */
function renderConsolidado() {
  $('#plano-tbody').innerHTML = S.meds.map(m => {
    const ls = S.linhas.filter(l => l.med.id === m.id && l.status !== 'normal');
    const nec = sum(ls.map(l => l.need)), plan = sum(ls.map(l => qtdFinal(l))), saldo = S.central[m.id]?.saldo || 0;
    const st = nec === 0 ? ['Sem necessidade', 'emerald'] : plan >= nec ? ['Saldo suficiente', 'emerald'] : plan > 0 ? ['Atendimento parcial', 'amber'] : ['Sem saldo', 'red'];
    return `<tr class="hover:bg-slate-50/80"><td class="px-4 py-3 font-medium text-slate-900">${esc(m.nome)}</td>
      <td class="px-4 py-3 text-right tabular-nums">${fmtN(saldo)}</td><td class="px-4 py-3 text-right tabular-nums">${fmtN(nec)}</td>
      <td class="px-4 py-3 text-right tabular-nums font-semibold">${fmtN(plan)}</td><td class="px-4 py-3 text-right tabular-nums ${saldo - plan < 0 ? 'text-red-600 font-semibold' : ''}">${fmtN(saldo - plan)}</td>
      <td class="px-4 py-3"><span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-${st[1]}-50 text-${st[1]}-700 ring-1 ring-${st[1]}-200">${st[0]}</span></td></tr>`;
  }).join('');

}
function renderRomaneios() {
  const porUn = {};
  S.linhas.filter(l => l.status !== 'normal' && qtdFinal(l) > 0).forEach(l => (porUn[l.un.id] ??= []).push(l));
  const ids = Object.keys(porUn).sort((a, b) => (S.uStats[a].pior === 'hoje' ? 0 : 1) - (S.uStats[b].pior === 'hoje' ? 0 : 1) || porUn[a][0].dias - porUn[b][0].dias);
  $('#romaneios').innerHTML = ids.length ? ids.map(id => {
    const u = S.unMap[id], its = porUn[id];
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex flex-col">
      <div class="flex items-start justify-between gap-2"><div><div class="font-semibold text-slate-900">${esc(u.nome)}</div><div class="mt-1">${tipoChip(u.tipo)}</div></div>${badge(S.uStats[id].pior)}</div>
      <ul class="mt-4 space-y-2 text-sm flex-1">${its.map(l => `<li class="flex justify-between gap-3"><span class="text-slate-600 truncate">${esc(l.med.nome)}</span><span class="tabular-nums font-semibold text-slate-900 whitespace-nowrap">${fmtN(qtdFinal(l))} <span class="text-xs font-normal text-slate-400">${esc(l.med.un)}</span></span></li>`).join('')}</ul>
      <button data-act="enviar-romaneio" data-uid="${esc(id)}" class="mt-4 w-full px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold transition">Enviar romaneio (${its.length} ${its.length > 1 ? 'itens' : 'item'})</button></div>`;
  }).join('') : '<div class="md:col-span-2 xl:col-span-3 bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center text-slate-500">Nenhum envio pendente. Toda a rede está dentro da cobertura planejada.</div>';
}

function renderVisao() { renderConsolidado(); }
function renderPlano() { renderTabela(); renderRomaneios(); }

/* ---- Sazonalidade ---- */
function dadosSaz(medId) {
  const h = S.historico[medId], mes = mesIdx(), ano = Number(S.data.slice(0, 4)), mesmo = ano === h.ano;
  const comp = mesmo ? h.ano_anterior : h.ano_atual;
  const real = MESES.map((_, i) => mesmo && i < mes ? h.ano_atual[i] : null);
  const rs = [], cs = [];
  for (let i = Math.max(0, mes - 3); i < mes; i++) if (real[i] != null) { rs.push(real[i]); cs.push(comp[i]); }
  const tend = cs.length ? sum(rs) / sum(cs) : 1.05;
  const proj = MESES.map((_, i) => i >= mes ? Math.round(comp[i] * tend) : (i === mes - 1 && real[i] != null ? real[i] : null));
  return { comp, real, proj, tend, mes };
}
function renderSaz() {
  const sel = $('#saz-med');
  if (!sel.options.length || sel.options.length !== S.meds.length) sel.innerHTML = S.meds.map(m => `<option value="${esc(m.id)}">${esc(m.nome)}</option>`).join('');
  sel.value = S.sazMed;
  const med = S.medMap[S.sazMed], d = dadosSaz(S.sazMed), mes = d.mes;
  const projMes = d.proj[mes], antMes = mes > 0 ? d.real[mes - 1] : null;
  const vAnt = antMes ? (projMes / antMes - 1) * 100 : null, vAno = (d.tend - 1) * 100;
  const card = (t, v, s, c = 'text-slate-900') => `<div class="rounded-xl bg-slate-50 p-4"><p class="text-xs font-medium text-slate-500">${t}</p><p class="text-xl font-bold ${c} mt-1">${v}</p><p class="text-xs text-slate-500 mt-0.5">${s}</p></div>`;
  const sinal = v => (v >= 0 ? '+' : '') + v.toFixed(0).replace('.', ',') + '%';
  $('#saz-cards').innerHTML =
    card(`Demanda projetada · ${MESES[mes]}`, fmtN(projMes) + ' ' + esc(med.un), 'consumo esperado da rede no mês') +
    card('Vs. mês anterior', vAnt == null ? '—' : sinal(vAnt), 'variação sobre o último mês fechado', vAnt > 10 ? 'text-amber-600' : 'text-slate-900') +
    card(`Vs. ${MESES[mes]} do ano anterior`, sinal(vAno), 'tendência de crescimento recente', vAno > 10 ? 'text-amber-600' : 'text-slate-900') +
    card('Fator sazonal do mês', med.saz[mes].toFixed(2).replace('.', ','), med.saz[mes] >= CONFIG.FATOR_ALTA_DEMANDA ? 'mês de alta demanda' : med.saz[mes] <= 0.8 ? 'mês de baixa demanda' : 'mês dentro da média', med.saz[mes] >= CONFIG.FATOR_ALTA_DEMANDA ? 'text-amber-600' : 'text-slate-900');

  $('#saz-strip').innerHTML = med.saz.map((f, i) => {
    const cor = f >= 1.3 ? 'bg-amber-400 text-amber-950' : f >= CONFIG.FATOR_ALTA_DEMANDA ? 'bg-amber-200 text-amber-900' : f <= 0.8 ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-700';
    return `<div class="rounded-lg p-2 text-center ${cor} ${i === mes ? 'ring-2 ring-brand-600' : ''}"><div class="text-[11px] font-medium">${MESES[i]}</div><div class="text-sm font-bold tabular-nums">${f.toFixed(2).replace('.', ',')}</div></div>`;
  }).join('');

  const ls = S.linhas.filter(l => l.med.id === med.id);
  const cobRede = sum(ls.map(l => l.qtd)) / (sum(ls.map(l => l.consumo)) || 1), cobCentral = (S.central[med.id]?.saldo || 0) / (sum(ls.map(l => l.consumo)) || 1);
  const prox = med.saz[(mes + 1) % 12];
  const rec = med.saz[mes] >= CONFIG.FATOR_ALTA_DEMANDA ? `Estamos em período de alta. Mantenha a cobertura de ${CONFIG.DIAS_COBERTURA_ALVO} dias e priorize as unidades com menos de ${CONFIG.LIMITE_ALTA_DEMANDA_DIAS} dias de estoque.`
    : prox >= CONFIG.FATOR_ALTA_DEMANDA ? `O próximo mês tem alta de cerca de ${Math.round((prox / med.saz[mes] - 1) * 100)}%. Vale antecipar o abastecimento das unidades.`
    : 'Demanda estável neste período. Siga a rotina de reposição.';
  $('#saz-insight').innerHTML = `<p>${rec}</p>
    <p><span class="font-semibold text-slate-800">Cobertura atual da rede:</span> ${Math.floor(cobRede)} dias de estoque nas unidades.</p>
    <p><span class="font-semibold text-slate-800">Saldo na central:</span> ${fmtN(S.central[med.id]?.saldo || 0)} ${esc(med.un)}, o que sustenta a rede por cerca de ${Math.floor(cobCentral)} dias.</p>`;

  const ctx = $('#saz-chart');
  const datasets = [
    { type: 'bar', label: 'Consumo realizado (ano atual)', data: d.real, backgroundColor: 'rgba(16,137,127,.85)', borderRadius: 6, order: 2 },
    { type: 'line', label: 'Consumo histórico (ano anterior)', data: d.comp, borderColor: '#94a3b8', backgroundColor: '#94a3b8', borderWidth: 2, pointRadius: 3, tension: .3, order: 1 },
    { type: 'line', label: 'Projeção de demanda', data: d.proj, borderColor: '#f59e0b', backgroundColor: '#f59e0b', borderWidth: 3, borderDash: [7, 5], pointRadius: 4, tension: .3, order: 0 }
  ];
  if (typeof Chart === 'undefined') { ctx.parentElement.innerHTML = '<p class="text-sm text-slate-500">Não foi possível carregar o Chart.js (verifique a conexão com a internet).</p>'; return; }
  if (S.chart) { S.chart.data.datasets = datasets; S.chart.options.scales.y.title.text = `Consumo mensal (${med.un})`; S.chart.update(); return; }
  S.chart = new Chart(ctx, {
    type: 'bar', data: { labels: MESES, datasets },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: c => c.parsed.y == null ? null : ` ${c.dataset.label}: ${fmtN(c.parsed.y)}` } } },
      scales: { y: { beginAtZero: true, title: { display: true, text: `Consumo mensal (${med.un})` }, ticks: { callback: v => fmtN(v) }, grid: { color: '#f1f5f9' } }, x: { grid: { display: false } } }
    }
  });
}

/* ---- Unidades ---- */
const TIPOS = [['todos', 'Todas'], ['UBS', 'UBS'], ['Policlínica', 'Policlínicas'], ['Hospital', 'Hospitais'], ['Almoxarifado Regional', 'Almoxarifados Regionais']];
function renderUnidades() {
  S._ops = oportunidades();
  $('#ops').innerHTML = S._ops.length ? S._ops.slice(0, 6).map((o, i) => `<div class="rounded-xl ring-1 ring-slate-200 p-4 flex items-center gap-4">
    <div class="min-w-0 flex-1 text-sm"><div class="font-semibold text-slate-900">${fmtN(o.qtd)} ${esc(o.med.un)} de ${esc(o.med.nome)}</div>
      <div class="text-slate-600 mt-1 truncate"><span class="font-medium">${esc(o.orig.un.nome)}</span> → <span class="font-medium">${esc(o.dest.un.nome)}</span></div>
      <div class="text-xs mt-1 text-slate-500">Origem com ${Math.floor(o.orig.dias)} dias de estoque${o.venc ? ` <span class="text-red-600 font-semibold">· lote vence em ${o.orig.diasVal} dias</span>` : ''} · Destino acaba em ${fmtDias(o.dest.dias)}</div></div>
    <button data-act="op-transfer" data-i="${i}" class="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold whitespace-nowrap">Transferir</button></div>`).join('')
    : '<p class="text-sm text-slate-400 lg:col-span-2">Nenhuma oportunidade de transferência no momento.</p>';

  $('#tabs-tipo').innerHTML = TIPOS.map(([k, t]) => {
    const n = k === 'todos' ? S.unidades.length : S.unidades.filter(u => u.tipo === k).length, ativo = S.tipoFiltro === k;
    return `<button data-act="tipo" data-t="${esc(k)}" class="px-3.5 py-2 rounded-lg text-sm font-semibold transition ${ativo ? 'bg-brand-600 text-white shadow-sm' : 'bg-white ring-1 ring-slate-200 text-slate-600 hover:bg-slate-50'}">${t} <span class="${ativo ? 'text-brand-100' : 'text-slate-400'} font-normal">${n}</span></button>`;
  }).join('');

  const us = S.unidades.filter(u => S.tipoFiltro === 'todos' || u.tipo === S.tipoFiltro);
  $('#unidades-grid').innerHTML = us.map(u => {
    const s = S.uStats[u.id];
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex flex-col">
      <div class="flex items-start justify-between gap-2"><div class="min-w-0"><div class="font-semibold text-slate-900 leading-snug">${esc(u.nome)}</div><div class="mt-1.5 flex items-center gap-2">${tipoChip(u.tipo)}<span class="text-xs text-slate-400">${esc(u.regiao || '')}</span></div></div>${badge(s.pior)}</div>
      <div class="grid grid-cols-3 gap-2 mt-4 text-center">
        <div class="rounded-lg bg-red-50 py-2"><div class="text-lg font-bold text-red-600">${s.hoje}</div><div class="text-[11px] text-red-700">Enviar hoje</div></div>
        <div class="rounded-lg bg-amber-50 py-2"><div class="text-lg font-bold text-amber-600">${s.atencao}</div><div class="text-[11px] text-amber-700">Atenção</div></div>
        <div class="rounded-lg bg-emerald-50 py-2"><div class="text-lg font-bold text-emerald-600">${s.normal}</div><div class="text-[11px] text-emerald-700">Normal</div></div></div>
      <p class="text-xs text-slate-500 mt-3">Menor cobertura: <span class="font-semibold ${corDias(s.menor.dias)}">${esc(s.menor.med.nome)} · ${fmtDias(s.menor.dias)}</span></p>
      ${s.venc.length ? `<div class="mt-3 rounded-lg bg-red-50 ring-1 ring-red-100 p-3 text-xs text-red-800"><div class="font-semibold mb-1">⚠ ${s.venc.length} lote(s) próximo(s) do vencimento</div>
        ${s.venc.slice(0, 2).map(l => `<div class="truncate">${esc(l.med.nome)} · ${l.diasVal < 0 ? 'vencido' : 'vence em ' + l.diasVal + ' dias'}</div>`).join('')}${s.venc.length > 2 ? `<div class="text-red-600">e mais ${s.venc.length - 2}…</div>` : ''}</div>` : '<div class="mt-3 text-xs text-emerald-700">✓ Nenhum lote próximo do vencimento</div>'}
      <div class="mt-4 pt-4 border-t border-slate-100 flex gap-2 mt-auto">
        <button data-act="ver-estoque" data-uid="${esc(u.id)}" class="flex-1 px-3 py-2 rounded-lg text-sm font-semibold ring-1 ring-slate-200 hover:bg-slate-50">Ver estoque</button>
        <button data-act="transfer-unidade" data-uid="${esc(u.id)}" class="flex-1 px-3 py-2 rounded-lg text-sm font-semibold bg-brand-50 text-brand-700 hover:bg-brand-100">Transferir entre Unidades</button></div></div>`;
  }).join('');
}

function verEstoque(uid) {
  const u = S.unMap[uid], ls = S.linhas.filter(l => l.un.id === uid);
  abrirModal(`<div class="p-6"><div class="flex justify-between items-start gap-3"><div><h3 class="text-lg font-semibold text-slate-900">${esc(u.nome)}</h3><div class="mt-1">${tipoChip(u.tipo)}</div></div><button data-act="fechar" class="text-slate-400 hover:text-slate-700 text-2xl leading-none">×</button></div>
    <div class="mt-4 overflow-x-auto"><table class="w-full text-sm"><thead class="text-xs text-slate-500 uppercase"><tr><th class="text-left py-2">Medicamento</th><th class="text-right py-2">Estoque</th><th class="text-right py-2">Acaba em</th><th class="text-left py-2 pl-4">Validade</th></tr></thead>
    <tbody class="divide-y divide-slate-100">${ls.map(l => `<tr><td class="py-2 pr-2"><div class="font-medium text-slate-800">${esc(l.med.nome)}</div><div class="mt-0.5">${badge(l.status)}</div></td><td class="py-2 text-right tabular-nums">${fmtN(l.qtd)}</td><td class="py-2 text-right font-semibold tabular-nums ${corDias(l.dias)}">${fmtDias(l.dias)}</td><td class="py-2 pl-4 text-xs">${validadeTxt(l)}</td></tr>`).join('')}</tbody></table></div></div>`, 'max-w-2xl');
}

/* ---- Transferência ---- */
function abrirTransfer(pre = {}) {
  let med = pre.medId;
  if (!med && pre.origemId) { const ls = S.linhas.filter(l => l.un.id === pre.origemId).sort((a, b) => b.dias - a.dias); med = ls[0].med.id; }
  med = med || S.meds[0].id;
  let orig = pre.origemId, dest = pre.destinoId;
  if (!dest) { const r = S.linhas.filter(l => l.med.id === med && l.un.id !== orig && l.status !== 'normal')[0]; dest = r?.un.id; }
  if (!orig) { const d = S.linhas.filter(l => l.med.id === med && l.un.id !== dest).sort((a, b) => b.dias - a.dias)[0]; orig = d?.un.id; }
  abrirModal(`<div class="p-6">
    <div class="flex justify-between items-start"><div><h3 class="text-lg font-semibold text-slate-900">Transferir entre Unidades</h3><p class="text-sm text-slate-500 mt-1">Mova o estoque de quem tem sobra para quem está precisando.</p></div><button data-act="fechar" class="text-slate-400 hover:text-slate-700 text-2xl leading-none">×</button></div>
    <div class="mt-5 space-y-4">
      <label class="block text-sm font-medium text-slate-700">Medicamento<select id="tf-med" class="mt-1 w-full px-3 py-2 rounded-lg ring-1 ring-slate-200 bg-white text-sm">${S.meds.map(m => `<option value="${esc(m.id)}" ${m.id === med ? 'selected' : ''}>${esc(m.nome)}</option>`).join('')}</select></label>
      <label class="block text-sm font-medium text-slate-700">Unidade de origem (quem envia)<select id="tf-orig" class="mt-1 w-full px-3 py-2 rounded-lg ring-1 ring-slate-200 bg-white text-sm"></select></label>
      <label class="block text-sm font-medium text-slate-700">Unidade de destino (quem recebe)<select id="tf-dest" class="mt-1 w-full px-3 py-2 rounded-lg ring-1 ring-slate-200 bg-white text-sm"></select></label>
      <label class="block text-sm font-medium text-slate-700">Quantidade<input id="tf-qtd" type="number" min="0" class="mt-1 w-full px-3 py-2 rounded-lg ring-1 ring-slate-200 text-sm"></label>
      <div id="tf-info" class="text-sm rounded-lg bg-slate-50 p-3 text-slate-600"></div>
    </div>
    <div class="mt-6 flex justify-end gap-2"><button data-act="fechar" class="px-4 py-2 rounded-lg text-sm font-semibold ring-1 ring-slate-200 hover:bg-slate-50">Cancelar</button><button id="tf-ok" class="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-600 hover:bg-brand-700 text-white disabled:bg-slate-300">Confirmar transferência</button></div></div>`);
  const $m = $('#tf-med'), $o = $('#tf-orig'), $d = $('#tf-dest'), $q = $('#tf-qtd'), $i = $('#tf-info'), $ok = $('#tf-ok');
  const L = (u, m) => S.linhas.find(l => l.un.id === u && l.med.id === m);
  function opcoes(selO, selD) {
    const m = $m.value, ls = S.linhas.filter(l => l.med.id === m);
    const o = l => `${l.un.nome} — ${fmtN(l.qtd)} ${l.med.un} (${l.dias >= 9000 ? '—' : Math.floor(l.dias) + ' dias'})`;
    $o.innerHTML = ls.map(l => `<option value="${esc(l.un.id)}" ${l.un.id === selO ? 'selected' : ''}>${esc(o(l))}</option>`).join('');
    $d.innerHTML = ls.map(l => `<option value="${esc(l.un.id)}" ${l.un.id === selD ? 'selected' : ''}>${esc(o(l))}</option>`).join('');
  }
  function sugerir() {
    const lo = L($o.value, $m.value), ld = L($d.value, $m.value); if (!lo || !ld) return;
    const passo = lo.med.passo, exc = Math.floor(Math.max(0, lo.qtd - lo.consumo * CONFIG.DIAS_MANTER_DOADOR) / passo) * passo;
    $q.step = passo; $q.value = Math.max(0, Math.min(exc, ld.need || Math.ceil(ld.consumo * CONFIG.DIAS_COBERTURA_ALVO / passo) * passo));
    info();
  }
  function info() {
    const lo = L($o.value, $m.value), ld = L($d.value, $m.value), q = Number($q.value) || 0; let msg = '', ok = true;
    if (lo.un.id === ld.un.id) { msg = 'Escolha unidades diferentes para origem e destino.'; ok = false; }
    else if (q <= 0) { msg = 'Informe uma quantidade maior que zero.'; ok = false; }
    else if (q > lo.qtd) { msg = `A origem só tem ${fmtN(lo.qtd)} ${lo.med.un} disponíveis.`; ok = false; }
    else {
      const dO = (lo.qtd - q) / lo.consumo, dD = (ld.qtd + q) / ld.consumo;
      msg = `Após a transferência: <b>${esc(lo.un.nome)}</b> ficará com ${fmtDias(dO)} de estoque${dO < 15 ? ' <span class="text-amber-600 font-semibold">(abaixo de 15 dias)</span>' : ''} e <b>${esc(ld.un.nome)}</b> com ${fmtDias(dD)}.` + (lo.diasVal <= CONFIG.DIAS_ALERTA_VALIDADE ? ` <span class="text-amber-700">O lote da origem vence em ${lo.diasVal} dias.</span>` : '');
    }
    $i.innerHTML = msg; $ok.disabled = !ok;
  }
  opcoes(orig, dest); if (pre.qtd) { $q.value = pre.qtd; info(); } else sugerir();
  $m.onchange = () => { opcoes(null, null); const ls = S.linhas.filter(l => l.med.id === $m.value); $o.value = [...ls].sort((a, b) => b.dias - a.dias)[0].un.id; const r = ls.find(l => l.status !== 'normal' && l.un.id !== $o.value) || ls.find(l => l.un.id !== $o.value); $d.value = r.un.id; sugerir(); };
  $o.onchange = $d.onchange = sugerir; $q.oninput = info;
  $ok.onclick = async () => { $ok.disabled = true; await transferir($m.value, $o.value, $d.value, Number($q.value)); };
}

/* ======================= Navegação e eventos ======================= */
const TITULOS = { visao: 'Visão Geral', plano: 'Transferência - Distribuidora Central', saz: 'Análise de Sazonalidade', unidades: 'Transferência - Unidades de Saúde' };
function definirGrupo(aberto) {
  $('#grupo-sub').classList.toggle('hidden', !aberto);
  $('#grupo-seta').style.transform = aberto ? 'rotate(180deg)' : '';
  $('#nav-grupo').setAttribute('aria-expanded', aberto);
}
function navegar(v) {
  S.view = v;
  document.querySelectorAll('.view').forEach(el => el.classList.toggle('hidden', el.id !== 'view-' + v));
  document.querySelectorAll('.nav-btn').forEach(b => {
    const on = b.dataset.view === v;
    const base = b.dataset.sub ? 'nav-btn w-full text-left pl-11 pr-3 py-2 rounded-lg text-sm font-medium transition ' : 'nav-btn w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition ';
    b.className = base + (on ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-50');
  });
  if (v === 'plano' || v === 'unidades') definirGrupo(true);
  $('#nav-grupo').classList.toggle('text-brand-700', v === 'plano' || v === 'unidades');
  $('#titulo-view').textContent = TITULOS[v];
  fecharMenu(); renderView();
}
const abrirMenu = () => { $('#sidebar').classList.remove('-translate-x-full'); $('#overlay').classList.remove('hidden'); };
const fecharMenu = () => { $('#sidebar').classList.add('-translate-x-full'); $('#overlay').classList.add('hidden'); };

document.addEventListener('click', async e => {
  if (e.target.id === 'modal-bg') return fecharModal();
  const t = e.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act;
  if (a === 'nav') navegar(t.dataset.view);
  else if (a === 'grupo') { const aberto = $('#grupo-sub').classList.contains('hidden'); definirGrupo(aberto); if (aberto && S.view !== 'plano' && S.view !== 'unidades') navegar('plano'); }
  else if (a === 'atualizar') atualizar();
  else if (a === 'reiniciar') reiniciar();
  else if (a === 'alerta-toggle') alertaAbrir(!$('#alerta-pop').classList.contains('aberto'));
  else if (a === 'alerta-fechar') alertaAbrir(false);
  else if (a === 'fechar') fecharModal();
  else if (a === 'enviar') {
    const l = S.linhas.find(x => x.key === t.dataset.key);
    t.disabled = true; const ok = await despachar([{ unidadeId: l.un.id, medId: l.med.id, qtd: qtdFinal(l) }]); if (!ok) t.disabled = false;
  }
  else if (a === 'aprovar-todos') {
    const ls = linhasFiltradas().filter(l => l.status !== 'normal' && qtdFinal(l) > 0);
    const un = new Set(ls.map(l => l.un.id)).size;
    if (await confirmar({ titulo: 'Aprovar e enviar todos?', texto: `Serão registradas <b>${ls.length} remessa(s)</b> para <b>${un} unidade(s)</b> com as quantidades exibidas na tabela.`, ok: 'Aprovar e enviar' }))
      despachar(ls.map(l => ({ unidadeId: l.un.id, medId: l.med.id, qtd: qtdFinal(l) })));
  }
  else if (a === 'enviar-romaneio') {
    const ls = S.linhas.filter(l => l.un.id === t.dataset.uid && l.status !== 'normal' && qtdFinal(l) > 0);
    despachar(ls.map(l => ({ unidadeId: l.un.id, medId: l.med.id, qtd: qtdFinal(l) })));
  }
  else if (a === 'tipo') { S.tipoFiltro = t.dataset.t; renderUnidades(); }
  else if (a === 'ver-estoque') verEstoque(t.dataset.uid);
  else if (a === 'transfer-novo') abrirTransfer();
  else if (a === 'transfer-unidade') abrirTransfer({ origemId: t.dataset.uid });
  else if (a === 'op-transfer') { const o = S._ops[Number(t.dataset.i)]; abrirTransfer({ medId: o.med.id, origemId: o.orig.un.id, destinoId: o.dest.un.id, qtd: o.qtd }); }
});

$('#tbody').addEventListener('input', e => {
  const inp = e.target.closest('.qtd-input'); if (!inp) return;
  const v = Math.max(0, Number(inp.value) || 0); S.edits[inp.dataset.key] = v;
  const btn = inp.closest('tr').querySelector('.btn-enviar'); btn.disabled = !(v > 0);
  atualizarBotaoAprovar();
});
$('#busca').addEventListener('input', e => { S.busca = e.target.value; renderTabela(); });
$('#filtro').addEventListener('change', e => { S.filtro = e.target.value; renderTabela(); });
$('#saz-med').addEventListener('change', e => { S.sazMed = e.target.value; renderSaz(); });
$('#data-input').addEventListener('change', e => irParaData(e.target.value));
$('#data-input').addEventListener('click', e => { try { e.target.showPicker(); } catch (_) {} });
$('#alerta-form').addEventListener('submit', alertaEnviar);
$('#alerta-email').addEventListener('input', () => { if ($('#alerta-msg').textContent) alertaMsg(''); });
$('#btn-menu').addEventListener('click', abrirMenu);
$('#overlay').addEventListener('click', fecharMenu);
document.addEventListener('keydown', e => { if (e.key === 'Escape') fecharModal(); });

/* ======================= Alertas de estoque por e-mail ======================= */
const EMAIL_GMAIL = /^[a-z0-9]+(?:[._+-][a-z0-9]+)*@gmail\.com$/i;
function alertaAbrir(abrir) {
  const pop = $('#alerta-pop'), btn = $('#alerta-btn');
  pop.classList.toggle('aberto', abrir);
  pop.setAttribute('aria-hidden', String(!abrir));
  btn.setAttribute('aria-expanded', String(abrir));
  if (abrir) setTimeout(() => $('#alerta-email').focus(), 50); else btn.focus();
}
function alertaMsg(texto, tipo) {
  const m = $('#alerta-msg'); m.textContent = texto || ''; m.className = 'alerta-msg' + (tipo ? ' ' + tipo : '');
  if (!texto) $('#alerta-email').classList.remove('invalido');
}
function alertaValidar(email) {
  if (!email) return 'Informe seu e-mail para receber o alerta.';
  if (!EMAIL_GMAIL.test(email)) return 'Informe um e-mail válido do Gmail, como exemplo@gmail.com.';
  return '';
}
/* Alerta contínuo: o e-mail fica só em memória e o monitoramento vale enquanto a página estiver aberta.
   Ao atualizar ou fechar a página, esta variável se perde e o alerta é encerrado. */
const ALERTA = { email: null, avisados: new Set() };
function alertaStatus() {
  const el = $('#alerta-ativo'), ativo = !!ALERTA.email;
  el.hidden = !ativo; el.textContent = ativo ? 'Alerta ativo para ' + ALERTA.email : '';
  $('#alerta-btn').classList.toggle('ativo', ativo);
}
// Confere os itens sem estoque (qtd <= 0) e avisa apenas os que ainda não foram avisados.
async function alertaVerificar() {
  if (!ALERTA.email) return { enviados: 0 };
  const zerados = S.linhas.filter(l => l.semEstoque), chaves = new Set(zerados.map(l => l.key));
  ALERTA.avisados.forEach(k => { if (!chaves.has(k)) ALERTA.avisados.delete(k); }); // item reabastecido: pode ser avisado de novo se zerar outra vez
  const novos = zerados.filter(l => !ALERTA.avisados.has(l.key));
  if (!novos.length) return { enviados: 0 };
  novos.forEach(l => ALERTA.avisados.add(l.key));
  try {
    await solicitarAlertaEmail(ALERTA.email, S.data, novos.map(l => ({
      medicamento_id: l.med.id, medicamento: l.med.nome, unidade_id: l.un.id, unidade: l.un.nome, estoque_atual: l.qtd
    }))); // api.js -> ponto de integração com o n8n
    return { enviados: novos.length };
  } catch (e) {
    novos.forEach(l => ALERTA.avisados.delete(l.key));
    return { enviados: 0, erro: true };
  }
}
function alertaNotificar(r) {
  if (r.erro) toast('Não foi possível enviar o alerta de estoque agora. Uma nova tentativa ocorre na próxima atualização.', 'error');
  else if (r.enviados) toast(`Alerta ${alertaEmailSimulado() ? 'simulado' : 'enviado'} para ${ALERTA.email}: ${r.enviados} item(ns) sem estoque.`, 'warn');
}
async function alertaEnviar(ev) {
  ev.preventDefault();
  const inp = $('#alerta-email'), btn = $('#alerta-enviar'), email = inp.value.trim();
  const erro = alertaValidar(email);
  if (erro) { alertaMsg(erro, 'erro'); inp.classList.add('invalido'); inp.focus(); return; }
  alertaMsg('');
  btn.disabled = true; btn.classList.add('carregando'); inp.disabled = true;
  const anterior = ALERTA.email;
  ALERTA.email = email; ALERTA.avisados = new Set();
  const r = await alertaVerificar();
  if (r.erro) {
    ALERTA.email = anterior;
    alertaMsg('Não foi possível ativar o alerta agora. Tente novamente em instantes.', 'erro');
  } else {
    inp.value = '';
    const agora = r.enviados ? ` ${alertaEmailSimulado() ? 'Alerta simulado' : 'Enviamos agora'}: ${r.enviados} item(ns) sem estoque.` : ' Nenhum medicamento está sem estoque agora.';
    alertaMsg(`Alerta ativado.${agora} Você será avisado de novos itens sem estoque enquanto esta página estiver aberta.`, 'ok');
  }
  alertaStatus();
  btn.disabled = false; btn.classList.remove('carregando'); inp.disabled = false;
}

/* ======================= Inicialização ======================= */
(async function init() {
  try { await carregarPainel(); calcular(); renderCabecalho(); renderKPIs(); navegar('visao'); }
  catch (e) {
    $('#kpis').innerHTML = `<div class="sm:col-span-2 xl:col-span-3 rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800"><b>Não foi possível carregar o painel.</b> ${esc(e.message)}. Verifique <code>CONFIG.URL_GET_PAINEL</code> ou defina <code>USAR_MOCK: true</code>.</div>`;
  }
})();
