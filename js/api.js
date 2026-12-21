/* FarmaSUS — api.js
   Configuração (CONFIG), dados de demonstração (mock) e comunicação com o backend (n8n).
   Deve ser carregado ANTES do script.js. */

/* =====================================================================
   CONFIGURAÇÃO — edite aqui para conectar ao seu backend (n8n)
   ===================================================================== */
const CONFIG = {
  USAR_MOCK: true,   // true = dados embutidos | false = usa os webhooks abaixo

  // Webhooks do n8n
  URL_GET_PAINEL:    'https://SEU-N8N.exemplo.com/webhook/farmasus/painel',   // GET  -> devolve o painel completo
  URL_POST_DESPACHO: 'https://SEU-N8N.exemplo.com/webhook/farmasus/despacho', // POST -> envios e transferências
  URL_POST_AVANCAR:  'https://SEU-N8N.exemplo.com/webhook/farmasus/avancar',  // POST -> leva a simulação até a data escolhida e abate o consumo do período
  URL_POST_ALERTA_EMAIL: 'https://hackathon-techgirls-n8n.vkd2ex.easypanel.host/webhook/farmasus/alerta-email', // POST -> solicita o e-mail de alertas de estoque
  ALERTA_EMAIL_REAL: true, // true = só o alerta de e-mail chama o n8n (mesmo com USAR_MOCK: true); false = alerta apenas simulado
  HEADERS: { 'Content-Type': 'application/json' }, // adicione aqui um token, se usar autenticação

  // Regras de negócio (ajuste conforme a política da distribuidora)
  DIAS_COBERTURA_ALVO: 30,        // quantos dias de estoque queremos em cada unidade após o envio
  LIMITE_ENVIO_HOJE_DIAS: 7,      // acaba em até X dias  -> "Enviar Hoje" (prazo de entrega + folga)
  LIMITE_ATENCAO_DIAS: 15,        // acaba em até X dias  -> "Atenção"
  LIMITE_ALTA_DEMANDA_DIAS: 21,   // com alta sazonal, "Atenção" já a partir de X dias
  FATOR_ALTA_DEMANDA: 1.15,       // fator sazonal a partir do qual o mês é de alta demanda
  DIAS_ALERTA_VALIDADE: 90,       // lote vence em até X dias -> alerta
  DIAS_SOBRA: 50,                 // cobertura a partir da qual a unidade tem "sobra"
  DIAS_MANTER_DOADOR: 25          // dias de estoque que a unidade doadora precisa manter
};

/* =====================================================================
   CONTRATO JSON esperado de URL_GET_PAINEL (o mock usa exatamente este formato)
   {
     "data_simulada": "2026-12-18",
     "medicamentos": [{ "id","nome","unidade_medida","passo_envio","saz":[12 fatores mensais] }],
     "unidades":     [{ "id","nome","tipo":"UBS|Policlínica|Hospital|Almoxarifado Regional","regiao" }],
     "estoques":     [{ "unidade_id","medicamento_id","quantidade","consumo_base_dia","lote","validade":"AAAA-MM-DD" }],
     "central":      [{ "medicamento_id","saldo","validade" }],
     "historico":    [{ "medicamento_id","ano","ano_anterior":[12 valores],"ano_atual":[12 valores] }],
     "despachos":    [{ "data","tipo":"envio|transferencia","medicamento","origem","destino","quantidade" }]  // opcional
   }
   POST URL_POST_DESPACHO:
     envio:         { tipo:"envio", data_simulada, itens:[{ unidade_id, medicamento_id, quantidade }] }
     transferência: { tipo:"transferencia", data_simulada, medicamento_id, origem_id, destino_id, quantidade }
   POST URL_POST_AVANCAR: { data_simulada (data atual da simulação), data_destino (data escolhida no calendário), dias (diferença) }
   POST URL_POST_ALERTA_EMAIL: { tipo:"alerta_estoque", email (somente @gmail.com), data_simulada,
                                 medicamentos:[{ medicamento_id, medicamento, unidade_id, unidade, estoque_atual }] }
     -> disparado quando surgem itens NOVOS sem estoque (estoque_atual <= 0) enquanto a página está aberta; "medicamentos" traz só os itens novos.
     -> o n8n deve enviar o e-mail na hora, sem guardar o endereço, e responder 2xx (qualquer outro status é exibido como erro).
   Após cada POST de despacho/avanço, o painel chama URL_GET_PAINEL de novo para se atualizar.
   ===================================================================== */


/* ======================= MOCK (dados realistas embutidos) ======================= */
function rng(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function gerarMock() {
  const r = rng(20261218);
  const data = '2026-12-18', mes = 11;
  const MEDS = [
    { id: 'dipirona',    nome: 'Dipirona 500 mg',           un: 'comp.',   base: 60, passo: 50, saz: [1.25,1.2,1.1,1.0,0.9,0.85,0.85,0.9,0.95,1.05,1.15,1.25] },
    { id: 'paracetamol', nome: 'Paracetamol 750 mg',        un: 'comp.',   base: 45, passo: 50, saz: [1.25,1.25,1.15,1.05,0.95,0.9,0.9,0.9,0.95,1.0,1.1,1.25] },
    { id: 'amoxicilina', nome: 'Amoxicilina 500 mg',        un: 'cáps.',   base: 30, passo: 50, saz: [0.9,0.9,0.95,1.05,1.15,1.25,1.25,1.15,1.05,0.95,0.9,0.9] },
    { id: 'oseltamivir', nome: 'Oseltamivir 75 mg',         un: 'cáps.',   base: 4,  passo: 10, saz: [0.5,0.5,0.7,1.0,1.5,1.9,1.8,1.3,0.9,0.6,0.5,0.5] },
    { id: 'salbutamol',  nome: 'Salbutamol spray 100 mcg',  un: 'frascos', base: 3,  passo: 5,  saz: [0.75,0.8,0.9,1.1,1.3,1.5,1.5,1.2,1.0,0.85,0.75,0.75] },
    { id: 'sro',         nome: 'Soro de Reidratação Oral',  un: 'sachês',  base: 25, passo: 50, saz: [1.5,1.5,1.3,1.0,0.8,0.7,0.7,0.75,0.85,1.0,1.25,1.45] },
    { id: 'losartana',   nome: 'Losartana 50 mg',           un: 'comp.',   base: 80, passo: 50, saz: [1,1,1,1,1,1,1,1,1,1,1,1] },
    { id: 'loratadina',  nome: 'Loratadina 10 mg',          un: 'comp.',   base: 20, passo: 50, saz: [0.9,0.9,0.95,1.05,1.0,0.9,0.95,1.2,1.5,1.4,1.1,0.95] }
  ];
  const UN = [
    ['u01','UBS Jardim das Flores','UBS','Região Oeste',1],
    ['u02','UBS Vila Nova','UBS','Região Leste',1.2],
    ['u03','UBS Centro','UBS','Região Central',1.4],
    ['u04','UBS Parque Industrial','UBS','Região Sul',0.9],
    ['u05','UBS São José','UBS','Região Norte',1.1],
    ['u06','UBS Santa Luzia','UBS','Região Oeste',0.8],
    ['u07','Policlínica Zona Norte','Policlínica','Região Norte',2.4],
    ['u08','Policlínica Zona Leste','Policlínica','Região Leste',2.0],
    ['u09','Hospital Municipal Dr. Alberto Neves','Hospital','Região Central',4],
    ['u10','Hospital Regional do Vale','Hospital','Região Sul',4.5],
    ['u11','Almoxarifado Regional Norte','Almoxarifado Regional','Região Norte',3],
    ['u12','Almoxarifado Regional Sul','Almoxarifado Regional','Região Sul',3.2]
  ].map(([id, nome, tipo, regiao, porte]) => ({ id, nome, tipo, regiao, porte }));
  const somaPorte = sum(UN.map(u => u.porte));

  const estoques = [];
  UN.forEach(u => MEDS.forEach(m => {
    const consumoBase = Math.max(1, Math.round(m.base * u.porte * (0.85 + r() * 0.3) * 10) / 10);
    const consEf = consumoBase * m.saz[mes];
    const x = r(); let dias;
    if (x < 0.16) dias = 1.5 + r() * 4.5; else if (x < 0.38) dias = 8 + r() * 10; else dias = 24 + r() * 50;
    const valDias = r() < 0.12 ? 20 + Math.floor(r() * 70) : 150 + Math.floor(r() * 420);
    estoques.push({
      unidade_id: u.id, medicamento_id: m.id, quantidade: Math.round(consEf * dias), consumo_base_dia: consumoBase,
      lote: `${m.id.slice(0, 3).toUpperCase()}-26${Math.floor(r() * 900) + 100}`, validade: addDias(data, valDias)
    });
  }));
  // Casos de demonstração (sobra com lote perto de vencer × unidade quase sem estoque)
  const patch = (uid, mid, dias, val) => {
    const e = estoques.find(x => x.unidade_id === uid && x.medicamento_id === mid);
    const m = MEDS.find(x => x.id === mid);
    e.quantidade = Math.round(e.consumo_base_dia * m.saz[mes] * dias);
    if (val != null) e.validade = addDias(data, val);
  };
  patch('u11', 'dipirona', 85, 38);   patch('u02', 'dipirona', 2.4, null);
  patch('u12', 'sro', 72, 200);       patch('u04', 'sro', 3.1, null);
  patch('u09', 'paracetamol', 66, 52); patch('u03', 'paracetamol', 4.2, null);
  patch('u10', 'loratadina', 60, 45);  patch('u05', 'loratadina', 5, null);

  const saldos = { dipirona: 62000, paracetamol: 40000, amoxicilina: 26000, oseltamivir: 900, salbutamol: 1500, sro: 14000, losartana: 80000, loratadina: 9000 };
  const dm = [31,28,31,30,31,30,31,31,30,31,30,31];
  return {
    data_simulada: data,
    medicamentos: MEDS.map(m => ({ id: m.id, nome: m.nome, unidade_medida: m.un, passo_envio: m.passo, saz: m.saz })),
    unidades: UN.map(({ porte, ...u }) => u),
    estoques,
    central: MEDS.map(m => ({ medicamento_id: m.id, saldo: saldos[m.id], validade: addDias(data, 240 + Math.floor(r() * 300)) })),
    historico: MEDS.map(m => {
      const rede = m.base * somaPorte;
      return {
        medicamento_id: m.id, ano: 2026,
        ano_anterior: dm.map((d, i) => Math.round(rede * d * m.saz[i] * (0.93 + r() * 0.14))),
        ano_atual:    dm.map((d, i) => Math.round(rede * d * m.saz[i] * (1.03 + r() * 0.10)))
      };
    }),
    despachos: []
  };
}

/* ======================= Comunicação com o backend ======================= */
async function chamar(url, { method = 'GET', body } = {}) {
  const resp = await fetch(url, { method, headers: CONFIG.HEADERS, body: body ? JSON.stringify(body) : undefined });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  const txt = await resp.text();
  return txt ? JSON.parse(txt) : {};
}

function aplicarPayload(p) {
  S.data = p.data_simulada;
  S.meds = p.medicamentos.map(m => ({ id: m.id, nome: m.nome, un: m.unidade_medida, passo: Number(m.passo_envio) || 1, saz: m.saz }));
  S.unidades = p.unidades.map(u => ({ ...u }));
  S.estoques = p.estoques.map(e => ({ unidadeId: e.unidade_id, medId: e.medicamento_id, qtd: Number(e.quantidade), consumoBase: Number(e.consumo_base_dia), lote: e.lote, validade: e.validade }));
  S.central = {}; (p.central || []).forEach(c => S.central[c.medicamento_id] = { saldo: Number(c.saldo), validade: c.validade });
  S.historico = {}; (p.historico || []).forEach(h => S.historico[h.medicamento_id] = h);
  if (p.despachos) S.despachos = p.despachos;
  S.medMap = Object.fromEntries(S.meds.map(m => [m.id, m]));
  S.unMap = Object.fromEntries(S.unidades.map(u => [u.id, u]));
  S.edits = {};
  if (!S.sazMed || !S.medMap[S.sazMed]) S.sazMed = S.meds[0]?.id;
}

async function carregarPainel() {
  if (CONFIG.USAR_MOCK) {
    if (!S.iniciado) { aplicarPayload(gerarMock()); S.iniciado = true; S.dataBase = S.data; S.base = JSON.parse(JSON.stringify({ estoques: S.estoques, central: S.central })); }
  } else {
    const r = await chamar(CONFIG.URL_GET_PAINEL);
    aplicarPayload(Array.isArray(r) ? r[0] : r);
    if (!S.dataBase) S.dataBase = S.data;
  }
}

/* ======================= Alerta de estoque por e-mail =======================
   >>> PONTO DE INTEGRAÇÃO COM O n8n <<<
   Chamada pelo alerta contínuo (script.js) sempre que surgem itens novos sem estoque.
   - Faz POST em CONFIG.URL_POST_ALERTA_EMAIL (Webhook do n8n) quando ALERTA_EMAIL_REAL é true ou USAR_MOCK é false.
   - Caso contrário (USAR_MOCK: true e ALERTA_EMAIL_REAL: false) apenas simula o envio: nenhum e-mail é enviado e o conteúdo aparece no console.
   Para mudar o que é enviado ao workflow, altere o `body` abaixo. */
const alertaEmailSimulado = () => CONFIG.USAR_MOCK && !CONFIG.ALERTA_EMAIL_REAL;
async function solicitarAlertaEmail(email, dataSimulada, medicamentos) {
  const body = { tipo: 'alerta_estoque', email, data_simulada: dataSimulada, medicamentos };
  if (alertaEmailSimulado()) { console.info('[FarmaSUS] Alerta simulado (nenhum e-mail enviado):', body); await sleep(700); return { ok: true }; }
  await chamar(CONFIG.URL_POST_ALERTA_EMAIL, { method: 'POST', body });
  return { ok: true };
}
