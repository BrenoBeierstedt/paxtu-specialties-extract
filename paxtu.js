const { chromium } = require('playwright');
const fs = require('fs');

const BASE_URL = 'https://paxtu.escoteiros.org.br/paxtu/main.do';
const SESSION_FILE = 'paxtu-session.json';
const TEST_MODE = false;

// Ramo vem por parâmetro: node paxtu.js "Escoteiro"  (default: Sênior)
const RAMOS_VALIDOS = ['Lobinho', 'Escoteiro', 'Sênior', 'Pioneiro'];
const RAMO = process.argv[2] || 'Sênior';
if (!RAMOS_VALIDOS.includes(RAMO)) {
  console.error(`[fatal] Ramo inválido: "${RAMO}". Use um de: ${RAMOS_VALIDOS.join(', ')}`);
  process.exit(1);
}

// Uma pasta por ramo, senão rodar com ramos diferentes sobrescreve os
// associado_N.json uns dos outros sem nenhum aviso.
const OUTPUT_DIR = `./output/${RAMO}`;

if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function step(label, fn) {
  return async (...args) => {
    console.log(`[STEP] ${label}...`);
    try {
      const result = await fn(...args);
      console.log(`[OK] ${label}`);
      return result;
    } catch (err) {
      console.error(`[ERRO] ${label}:`, err.message);
      throw err;
    }
  };
}

// ---------- Sessão ----------

async function generateSession() {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(BASE_URL);
  console.log('Faça login manualmente na janela aberta. Aguardando...');

  await page.waitForURL('**/main.do', { timeout: 0 });

  await context.storageState({ path: SESSION_FILE });
  console.log('Sessão salva em', SESSION_FILE);

  await browser.close();
}

function isSessionValid() {
  return fs.existsSync(SESSION_FILE);
}

// ---------- Helpers de campo (Dados Pessoais) ----------

// Os campos dessa tela usam <div class="floating-label"> + <input> irmão, não <label> semântico.
async function extractCampoPorLabel(page, labelText) {
  return page.evaluate((labelText) => {
    const el = Array.from(document.querySelectorAll('.floating-label'))
      .find(l => l.textContent.trim() === labelText);
    if (!el) return null;
    const input = el.parentElement.querySelector('input');
    return input ? input.value.trim() : null;
  }, labelText);
}

const extractNome = step('Extrair nome do associado', async (page) => {
  const nomeCompleto = await extractCampoPorLabel(page, 'Nome Completo');
  if (!nomeCompleto) return nomeCompleto;
  const partes = nomeCompleto.trim().split(/\s+/);
  if (partes.length < 2) return partes[0];
  return `${partes[0]} ${partes[1][0]}.`; // nome + inicial do sobrenome, ex: "Benicio B."
});

async function getRegistroAtual(page) {
  return extractCampoPorLabel(page, 'Registro');
}

// ---------- Extração de especialidades ----------

const extractAssociado = step('Extrair dados do associado', async (page) => {
  const nome = await extractNome(page);

  await page.getByRole('button', { name: 'Vida Escoteira' }).click();

  await page.locator('.grid-panel.grid-panel-img.grid-panel-grid-editor')
    .first()
    .waitFor({ state: 'visible', timeout: 10000 })
    .catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);

  const especialidades = await extractEspecialidades(page);

  return { nome, especialidades };
});

async function extractItensModal(page) {
  const modal = page.locator('.x-window.x-panel-popup').last();
  await modal.waitFor({ state: 'visible', timeout: 8000 });

  const itens = await modal.evaluate((modalEl) => {
    const rows = Array.from(modalEl.querySelectorAll('.x-grid3-row'));
    return rows.map((r) => {
      const getCell = (idx) => {
        const cell = r.querySelector(`.x-grid3-td-${idx}`);
        return cell ? cell.textContent.trim() : '';
      };
      const checkImg = r.querySelector('.x-grid3-td-3 img');
      const concluido = checkImg ? checkImg.src.endsWith('/checked.png') : false;
      return {
        item: getCell(0),
        descricao: getCell(1),
        data: getCell(2),
        concluido,
      };
    });
  });

  await modal.locator('.x-tool-close').click();
  await modal.waitFor({ state: 'hidden', timeout: 8000 });

  return itens;
}

const extractEspecialidades = step('Extrair especialidades do associado', async (page) => {
  const gridSelector = '.grid-panel.grid-panel-img.grid-panel-grid-editor';
  const grid = page.locator(gridSelector).first();

  if (await grid.count() === 0) return [];

  // A grid às vezes fica montada (cabeçalho já presente) mas ainda sem
  // linhas no instante exato em que checamos — espera ativa por linhas
  // aparecerem antes de desistir, em vez de aceitar 0 na primeira checagem.
  let totalRows = await grid.locator('.x-grid3-row').count();
  if (totalRows === 0) {
    const start = Date.now();
    while (Date.now() - start < 10000 && totalRows === 0) {
      await page.waitForTimeout(500);
      totalRows = await grid.locator('.x-grid3-row').count();
    }
  }
  if (totalRows === 0) {
    console.warn('[AVISO] extractEspecialidades: 0 linhas mesmo após espera extra — associado pode realmente não ter especialidades, ou a grid não carregou a tempo.');
  }

  const especialidades = [];

  for (let i = 0; i < totalRows; i++) {
    const row = grid.locator('.x-grid3-row').nth(i);

    const basico = await row.evaluate((rowEl) => {
      const getCell = (idx) => {
        const cell = rowEl.querySelector(`.x-grid3-td-${idx}`);
        return cell ? cell.textContent.trim() : '';
      };
      return {
        nome: getCell(1),
        itensResumo: getCell(2),
        nivel: getCell(3),
        data: getCell(4),
      };
    });

    if (!basico.nome) continue;

    let itens = [];
    try {
      await row.locator('.x-grid3-td-2').click();
      itens = await extractItensModal(page);
    } catch (err) {
      console.warn(`[AVISO] Falha ao abrir itens de "${basico.nome}" na 1ª tentativa: ${err.message}. Tentando novamente...`);
      try {
        await page.keyboard.press('Escape').catch(() => {});
        await row.locator('.x-grid3-td-2').click({ force: true });
        itens = await extractItensModal(page);
      } catch (err2) {
        console.warn(`[AVISO] Não foi possível obter os itens de "${basico.nome}": ${err2.message}`);
        itens = [];
      }
    }

    especialidades.push({ ...basico, itens });
  }

  return especialidades;
});

// ---------- Filtro de Ramo ----------

const setFiltroRamo = step(`Definir filtro Ramo = ${RAMO}`, async (page) => {
  // A seta (trigger) é uma <img> irmã do input, não o próprio input — clicar
  // no input às vezes não dispara a abertura da lista. Há 4 setas na tela,
  // na mesma ordem dos filtros: Registro definitivo(0), Categoria(1), Ramo(2), Ativo(3).
  const ramoTrigger = page.locator('img.x-form-arrow-trigger').nth(2);
  await ramoTrigger.click();

  const opcaoRamo = page.locator('.x-combo-list-item', { hasText: RAMO })
    .filter({ hasText: new RegExp(`^${RAMO}$`) });
  await opcaoRamo.first().waitFor({ state: 'visible', timeout: 5000 });
  await opcaoRamo.first().click();

  // Espera o dropdown fechar de vez antes de clicar em "Pesquisar" — clicar
  // rápido demais pode deixar esse clique cair no overlay da lista ainda
  // aberta (que intercepta o pointer event e engole o clique em silêncio).
  await page.waitForTimeout(500);

  // Botão de busca real: <table class="x-btn-wrap x-btn botao-procurar"><button>...
  const btnPesquisar = page.locator('table.botao-procurar button').first();
  await btnPesquisar.waitFor({ state: 'visible', timeout: 5000 });
  try {
    await btnPesquisar.click({ timeout: 5000 });
  } catch (err) {
    console.warn(`[AVISO] Clique em "Pesquisar" falhou na 1ª tentativa: ${err.message}. Tentando com force...`);
    await btnPesquisar.click({ force: true });
  }

  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
});

// ---------- Lista de associados ----------

// Cada associado é uma .x-grid3-row contendo várias divs .secao-texto-titulo
// (nome, "Registro: X", "Ativo: Sim", "Já registrado..."). O nome é sempre
// a primeira .secao-texto-titulo.col-12; o registro está na primeira .col-6.
function linhasAssociados(page) {
  return page.locator('.x-grid3-row:has(.secao-texto-titulo)');
}

async function getInfoLinha(page, index) {
  const row = linhasAssociados(page).nth(index);
  return row.evaluate((el) => {
    const nomeEl = el.querySelector('.secao-texto-titulo.col-12');
    const regEl = el.querySelector('.secao-texto-titulo.col-6');
    const nome = nomeEl ? nomeEl.textContent.trim() : null;
    const regMatch = regEl ? regEl.textContent.match(/(\d+)/) : null;
    return { nome, registro: regMatch ? regMatch[1] : null };
  });
}

async function clicarLinha(page, index) {
  const row = linhasAssociados(page).nth(index);
  await row.locator('.secao-texto-titulo.col-12').first().click();
}

// Aguarda a tela de Dados Pessoais carregar o associado esperado (comparando
// o nº de Registro), pois a navegação da lista para o detalhe passa por um
// estado transitório antes de estabilizar.
async function aguardarAssociadoCorreto(page, registroEsperado, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const atual = await getRegistroAtual(page);
    if (atual === registroEsperado) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

// ---------- Paginação ----------

async function goToNextPage(page) {
  return page.evaluate(() => {
    const label = Array.from(document.querySelectorAll('*'))
      .find(el => el.children.length === 0 && el.textContent.trim().startsWith('Mostrando'));
    if (!label) return false;

    const container = label.closest('table')?.parentElement || label.parentElement;
    const buttons = container ? Array.from(container.querySelectorAll('button')) : [];
    if (buttons.length < 2) return false;

    const nextBtn = buttons[1];
    const wrapTable = nextBtn.closest('table.x-btn-wrap');
    const disabled = wrapTable ? wrapTable.classList.contains('x-item-disabled-2') : true;
    if (disabled) return false;

    nextBtn.click();
    return true;
  });
}

// ---------- Execução principal ----------

async function run() {
  if (!isSessionValid()) {
    console.log('Nenhuma sessão encontrada. Gerando nova sessão...');
    await generateSession();
  }

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ storageState: SESSION_FILE });
  const page = await context.newPage();

  await page.goto(BASE_URL);

  await page.getByText('Associado', { exact: true }).click();
  await page.getByText('Dados dos Associados', { exact: true }).click();
  await page.waitForTimeout(1000);

  await setFiltroRamo(page);

  const resultados = [];
  let continuar = true;
  let paginaAtual = 1;
  let processed = 0;

  while (continuar) {
    console.log(`[INFO] Processando página ${paginaAtual}...`);

    await page.locator('.ext-el-mask').waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    await linhasAssociados(page).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});

    const total = await linhasAssociados(page).count();
    console.log(`[INFO] ${total} associados encontrados nesta página`);

    for (let i = 0; i < total; i++) {
      const { nome: nomeLista, registro } = await getInfoLinha(page, i);

      if (!registro) {
        console.warn(`[AVISO] Linha ${i} sem número de registro identificável, pulando.`);
        continue;
      }

      await clicarLinha(page, i);

      let ok = await aguardarAssociadoCorreto(page, registro);
      if (!ok) {
        console.warn(`[AVISO] Associado "${nomeLista}" (registro ${registro}) não carregou a tempo. Tentando clicar novamente...`);
        await clicarLinha(page, i).catch(() => {});
        ok = await aguardarAssociadoCorreto(page, registro);
      }

      if (!ok) {
        console.warn(`[AVISO] Não foi possível abrir o associado "${nomeLista}" (registro ${registro}). Pulando.`);
        continue;
      }

      const dados = await extractAssociado(page);
      resultados.push(dados);
      processed++;

      console.log(`[ASSOCIADO ${processed}] ${dados.nome}`);

      const filename = `${OUTPUT_DIR}/associado_${processed}.json`;
      fs.writeFileSync(filename, JSON.stringify(dados, null, 2));
      console.log(`[INFO] Salvo ${filename}`);

      await page.getByRole('button', { name: 'Voltar' }).click();
      await page.locator('.ext-el-mask').waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
      await linhasAssociados(page).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(300);

      if (TEST_MODE) {
        continuar = false;
        break;
      }
    }

    if (TEST_MODE) break;

    const avançou = await goToNextPage(page);
    if (avançou) {
      await page.waitForTimeout(1000);
      paginaAtual++;
    } else {
      continuar = false;
    }
  }

  console.log('--- RESULTADO FINAL ---');
  console.log(JSON.stringify(resultados, null, 2));

  await browser.close();
  return resultados;
}

run().catch(err => {
  console.error('Erro fatal:', err);
  process.exit(1);
});