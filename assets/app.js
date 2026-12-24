/**
 * ZEROVA BESS ROI Calculator — Frontend UI Controller (GitHub Pages Static Edition)
 * ---------------------------------------------------------------------------------
 * 計算公式已完全抽離至 assets/calc-engine.js；
 * 費率、範例與預設參數獨立於 data/*.json；
 * 本檔僅負責表單互動、本機參數載入（localStorage）、SVG 圖表、分享連結與列印控制。
 */

(function () {
  const LOCAL_PARAMS_KEY = 'zerova_bess_roi_private_params_v1';

  const state = {
    tariffs: null,
    templates: null,
    baseParams: null,
    localParamsActive: false,
    inputMode: 'seasonal',
    monthly: Array.from({ length: 12 }, (_, i) => ({ m: i + 1, pk: '', off: '', max: '' })),
    isInternal: true,
    presentationMode: false,
    quickCc: { aggCc: 600, conCc: 800 },
    lastResult: null,
    overrideTouched: false,
    calcTimer: null,
    calcSeq: 0
  };

  const $ = id => document.getElementById(id);
  const numVal = (id, fb = 0) => {
    const el = $(id);
    if (!el || el.value === '') return fb;
    const v = parseFloat(el.value);
    return Number.isFinite(v) ? v : fb;
  };
  const fmtNum = (n, d = 0) => (Number.isFinite(n) ? n.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
  const fmtWan = (ntd, d = 1) => (Number.isFinite(ntd) ? (ntd / 10000).toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' 萬' : '—');
  const fmtNtd = ntd => {
    if (!Number.isFinite(ntd)) return '—';
    const r = Math.round(ntd);
    return (r < 0 ? '-$' : '$') + Math.abs(r).toLocaleString('zh-TW');
  };
  const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function safeStorageGet(key) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }
  function safeStorageSet(key, val) {
    try { window.localStorage.setItem(key, val); return true; } catch { return false; }
  }
  function safeStorageRemove(key) {
    try { window.localStorage.removeItem(key); } catch {}
  }

  // UTF-8 safe Base64URL encoding for client share links
  function encodeSharePayload(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decodeSharePayload(str) {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const bin = atob(padded);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  async function fetchJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // =========================================================
  // Data Bootstrap
  // =========================================================
  async function bootstrap() {
    const fb = window.ZerovaCalc.FALLBACK_PUBLIC;
    try {
      state.tariffs = await fetchJson('./data/tariffs.json');
      state.templates = await fetchJson('./data/templates.json');
      state.baseParams = await fetchJson('./data/default-params.json');
    } catch {
      state.tariffs = fb.tariffs;
      state.templates = fb.templates;
      state.baseParams = fb.defaultParams;
      toast('偵測為本機直接開啟（file://），已改用內建公開備援資料');
    }

    // Check if sales rep has saved private params locally in this browser
    const savedRaw = safeStorageGet(LOCAL_PARAMS_KEY);
    if (savedRaw) {
      try {
        const saved = JSON.parse(savedRaw);
        state.baseParams = { ...state.baseParams, ...saved };
        state.localParamsActive = true;
      } catch {
        safeStorageRemove(LOCAL_PARAMS_KEY);
      }
    }

    const brand = state.baseParams.brandName || 'ZEROVA';
    const title = state.baseParams.toolTitle || '儲能投資效益與 ROI 評估工具';
    const subtitle = state.baseParams.toolSubtitle || '表後儲能與 ESCO 分潤評估｜通用版試算';
    $('appBrandTitle').textContent = `${brand} ${title}`;
    $('appBrandSubtitle').textContent = subtitle;

    fillOverrideInputs(state.baseParams);

    let loadedFromHash = false;
    if (window.location.hash.startsWith('#case=')) {
      try {
        const shared = decodeSharePayload(window.location.hash.slice(6));
        applyInputObject(shared);
        state.isInternal = false;
        state.presentationMode = true;
        loadedFromHash = true;
        toast('已載入客戶專屬評估分析頁');
      } catch {
        toast('分享連結參數異常，已改載入預設範例');
      }
    }

    if (!loadedFromHash) {
      applyTemplate('fleet_demo');
    }

    syncModeClasses();
    bindEvents();
    triggerCalc();
  }

  function fillOverrideInputs(cfg) {
    if (!cfg) return;
    $('cfgUnitKw').value = cfg.unitKw ?? 125;
    $('cfgUnitKwh').value = cfg.unitKwh ?? 261;
    $('cfgDod').value = cfg.dodPct ?? 90;
    $('cfgRte').value = cfg.rtePct ?? 88;
    $('cfgCv').value = cfg.cv ?? 0.20;
    $('cfgDeg').value = cfg.degPct ?? 2.5;
    $('cfgCapexPerKwh').value = cfg.capexPerKwh ?? 10000;
    $('cfgEpcFixedWan').value = (cfg.epcFixed ?? 5000000) / 10000;
    $('cfgEpcPerCabWan').value = (cfg.epcPerCab ?? 0) / 10000;
    $('cfgOmWan').value = (cfg.omYr ?? 0) / 10000;
    $('cfgAdrPerKw').value = cfg.adrPerKw ?? 400;
    $('cfgResPerKw').value = cfg.resPerKw ?? 500;
    $('cfgClientShare').value = Math.round((cfg.clientShare ?? 0.15) * 100);
    $('clientShareLabel').textContent = $('cfgClientShare').value + '%';
  }

  function readAllCfgInputs() {
    return {
      unitKw: numVal('cfgUnitKw', 125),
      unitKwh: numVal('cfgUnitKwh', 261),
      dodPct: numVal('cfgDod', 90),
      rtePct: numVal('cfgRte', 88),
      cv: numVal('cfgCv', 0.20),
      degPct: numVal('cfgDeg', 2.5),
      capexPerKwh: numVal('cfgCapexPerKwh', 10000),
      epcFixed: numVal('cfgEpcFixedWan', 500) * 10000,
      epcPerCab: numVal('cfgEpcPerCabWan', 0) * 10000,
      omYr: numVal('cfgOmWan', 0) * 10000,
      adrPerKw: numVal('cfgAdrPerKw', 400),
      resPerKw: numVal('cfgResPerKw', 500),
      clientShare: numVal('cfgClientShare', 15) / 100,
      maxCabinets: state.baseParams?.maxCabinets ?? 8
    };
  }

  function readOverrideInputs() {
    if (!state.isInternal || !state.overrideTouched) return null;
    return readAllCfgInputs();
  }

  function syncModeClasses() {
    document.body.classList.toggle('client-mode', !state.isInternal);
    document.body.classList.toggle('client-presentation', state.presentationMode);
    $('kpiClientBillCutCard').classList.toggle('hidden', state.isInternal);
    $('btnBackToEdit').classList.toggle('hidden', !state.presentationMode);

    const viewBtn = $('btnViewToggle');
    viewBtn.textContent = state.isInternal ? '客戶簡報版' : '內部業務版';
    viewBtn.classList.toggle('active', !state.isInternal);

    $('backendCfgHint').textContent = state.localParamsActive
      ? '目前已套用「本機瀏覽器私有參數」（僅存於此裝置，不上傳至 GitHub）。'
      : '目前讀取公開 data/default-params.json 參考值；建議真實成本改以「匯入本機參數 JSON」載入，勿上傳公開 GitHub。';

    const badge = $('engineModeBadge');
    if (state.localParamsActive) {
      badge.textContent = '已載入本機私有參數';
      badge.className = 'badge badge-green';
    } else {
      badge.textContent = 'GitHub Pages 靜態版';
      badge.className = 'badge badge-blue';
    }
  }

  // =========================================================
  // Form Read / Apply
  // =========================================================
  function collectPublicInput() {
    const tariffType = $('tariffType').value;
    return {
      inputMode: state.inputMode,
      siteName: $('siteName').value.trim(),
      clientContact: $('clientContact').value.trim(),
      salesOwner: $('salesOwner').value.trim(),
      quoteNo: $('quoteNo').value.trim(),
      notes: $('notes').value.trim(),
      tariffType,
      customTariff: tariffType === 'CUSTOM' ? {
        pkS: numVal('cPkS', 11.85), offS: numVal('cOffS', 2.90),
        pkNS: numVal('cPkNS', 11.53), offNS: numVal('cOffNS', 2.76),
        basicS: numVal('cBasS', 44.84), basicNS: numVal('cBasNS', 32.87)
      } : null,
      currentContractKw: numVal('currentContractKw', 1000),
      targetContractKw: numVal('targetContractRange', 600),
      summerMonths: numVal('summerMonths', 4),
      nonsummerMonths: numVal('nonsummerMonths', 8),
      summerPeakKwh: numVal('summerPeakKwh', 0),
      summerOffpeakKwh: numVal('summerOffpeakKwh', 0),
      summerMaxKw: numVal('summerMaxKw', 0),
      nonsummerPeakKwh: numVal('nonsummerPeakKwh', 0),
      nonsummerOffpeakKwh: numVal('nonsummerOffpeakKwh', 0),
      nonsummerMaxKw: numVal('nonsummerMaxKw', 0),
      singleMonth: numVal('singleMonth', 7),
      singlePeakKwh: numVal('singlePeakKwh', 0),
      singleOffpeakKwh: numVal('singleOffpeakKwh', 0),
      singleMaxKw: numVal('singleMaxKw', 0),
      monthly: state.monthly.map(r => ({ ...r })),
      hasDlb: $('hasDlb').checked,
      includeAncillary: $('includeAncillary').checked,
      cabinetSelect: $('cabinetSelect').value || 'auto',
      chargerCount: numVal('chargerCount', 0),
      chargerRatedKw: numVal('chargerRatedKw', 0),
      transformerKva: numVal('transformerKva', 0),
      overContractFeeYr: numVal('overContractFeeYr', 0),
      growthPct: numVal('growthRange', 100),
      actualBillNtd: $('actualBillNtd').value === '' ? '' : numVal('actualBillNtd', 0)
    };
  }

  function applyInputObject(p) {
    if (!p) return;
    $('siteName').value = p.siteName ?? '';
    $('clientContact').value = p.clientContact ?? '';
    $('salesOwner').value = p.salesOwner ?? '';
    $('quoteNo').value = p.quoteNo ?? '';
    $('notes').value = p.notes ?? '';
    $('tariffType').value = p.tariffType || 'EV_HV_2TIER';
    $('customTariffBox').classList.toggle('hidden', $('tariffType').value !== 'CUSTOM');
    if (p.customTariff) {
      $('cPkS').value = p.customTariff.pkS ?? 11.85;
      $('cOffS').value = p.customTariff.offS ?? 2.90;
      $('cPkNS').value = p.customTariff.pkNS ?? 11.53;
      $('cOffNS').value = p.customTariff.offNS ?? 2.76;
      $('cBasS').value = p.customTariff.basicS ?? 44.84;
      $('cBasNS').value = p.customTariff.basicNS ?? 32.87;
    }
    const curCc = Number(p.currentContractKw ?? 1000);
    const tgtCc = Math.min(curCc, Number(p.targetContractKw ?? 600));
    $('currentContractKw').value = curCc;
    $('targetContractRange').max = Math.max(200, curCc);
    $('targetContractRange').value = Math.max(200, tgtCc);
    $('targetContractLabel').textContent = fmtNum(tgtCc) + ' kW';

    $('summerMonths').value = p.summerMonths ?? 4;
    $('nonsummerMonths').value = p.nonsummerMonths ?? 8;
    $('summerPeakKwh').value = p.summerPeakKwh ?? 0;
    $('summerOffpeakKwh').value = p.summerOffpeakKwh ?? 0;
    $('summerMaxKw').value = p.summerMaxKw ?? 0;
    $('nonsummerPeakKwh').value = p.nonsummerPeakKwh ?? 0;
    $('nonsummerOffpeakKwh').value = p.nonsummerOffpeakKwh ?? 0;
    $('nonsummerMaxKw').value = p.nonsummerMaxKw ?? 0;
    $('singleMonth').value = p.singleMonth ?? 7;
    $('singlePeakKwh').value = p.singlePeakKwh ?? 0;
    $('singleOffpeakKwh').value = p.singleOffpeakKwh ?? 0;
    $('singleMaxKw').value = p.singleMaxKw ?? 0;
    $('hasDlb').checked = p.hasDlb !== undefined ? Boolean(p.hasDlb) : true;
    $('includeAncillary').checked = p.includeAncillary !== undefined ? Boolean(p.includeAncillary) : true;
    $('cabinetSelect').value = p.cabinetSelect || 'auto';
    $('chargerCount').value = p.chargerCount ?? 0;
    $('chargerRatedKw').value = p.chargerRatedKw ?? 240;
    $('transformerKva').value = p.transformerKva ?? 0;
    $('overContractFeeYr').value = p.overContractFeeYr ?? 0;
    $('growthRange').value = p.growthPct ?? 100;
    $('growthLabel').textContent = $('growthRange').value + '%';
    $('actualBillNtd').value = p.actualBillNtd ?? '';

    if (Array.isArray(p.monthly) && p.monthly.length > 0) {
      state.monthly = p.monthly.map(r => ({ m: r.m, pk: r.pk, off: r.off, max: r.max }));
    }
    setInputMode(p.inputMode || 'seasonal', false);
    renderMonthlyTable();
  }

  function applyTemplate(key) {
    const t = state.templates[key];
    if (!t) return;
    $('presetSelect').value = key;
    applyInputObject(t);
  }

  function setInputMode(mode, recalc = true) {
    state.inputMode = mode;
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    $('panelSeasonal').classList.toggle('hidden', mode !== 'seasonal');
    $('panelSingle').classList.toggle('hidden', mode !== 'single');
    $('panelMonthly12').classList.toggle('hidden', mode !== 'monthly12');
    if (recalc) scheduleCalc();
  }

  function renderMonthlyTable() {
    const summerList = state.tariffs.calendar.summerMonths;
    $('monthlyTableBody').innerHTML = state.monthly.map((r, i) => {
      const isS = summerList.includes(r.m);
      return `<tr class="${isS ? 'summer-row' : ''}">
        <td style="font-weight:700;color:${isS ? 'var(--warn)' : 'var(--primary)'};">${r.m}月${isS ? '*' : ''}</td>
        <td><input type="number" min="0" data-idx="${i}" data-key="pk" value="${r.pk ?? ''}" /></td>
        <td><input type="number" min="0" data-idx="${i}" data-key="off" value="${r.off ?? ''}" /></td>
        <td><input type="number" min="0" data-idx="${i}" data-key="max" value="${r.max ?? ''}" /></td>
      </tr>`;
    }).join('');
  }

  function populateCabinetSelect(meta) {
    const sel = $('cabinetSelect');
    const prev = sel.value || 'auto';
    const maxN = meta.maxCabinets || 8;
    const opts = ['<option value="auto">自動推薦最佳 ROI 配置</option>'];
    for (let n = 1; n <= maxN; n++) {
      opts.push(`<option value="${n}">${n} 櫃（${fmtNum(n * meta.unitKw)} kW / ${fmtNum(n * meta.unitKwh)} kWh）</option>`);
    }
    if (sel.options.length !== opts.length || sel.dataset.unitKw !== String(meta.unitKw) || sel.dataset.unitKwh !== String(meta.unitKwh)) {
      sel.innerHTML = opts.join('');
      sel.dataset.unitKw = String(meta.unitKw);
      sel.dataset.unitKwh = String(meta.unitKwh);
      sel.value = Array.from(sel.options).some(o => o.value === prev) ? prev : 'auto';
    }
  }

  // =========================================================
  // Calculation Dispatch (Calls external assets/calc-engine.js)
  // =========================================================
  function scheduleCalc() {
    clearTimeout(state.calcTimer);
    state.calcTimer = setTimeout(() => triggerCalc(), 16);
  }

  function triggerCalc() {
    const seq = ++state.calcSeq;
    const input = collectPublicInput();
    const override = readOverrideInputs();
    if (override) input.overrideConfig = override;

    $('growthLabel').textContent = $('growthRange').value + '%';
    $('clientShareLabel').textContent = $('cfgClientShare').value + '%';

    const result = window.ZerovaCalc.calculate(input, state.baseParams, state.tariffs, {
      isInternal: state.isInternal,
      modeLabel: 'STATIC_PAGES'
    });
    if (seq !== state.calcSeq) return;
    state.lastResult = result;
    renderDashboard(result, input);
  }

  // =========================================================
  // Dashboard Rendering
  // =========================================================
  function renderAlert(elId, type, text) {
    const box = $(elId);
    if (!text) { box.innerHTML = ''; return; }
    const cls = type === 'danger' ? 'callout-red' : type === 'warn' ? 'callout-warn' : 'callout-blue';
    box.innerHTML = `<div class="callout ${cls}"><div>${escapeHtml(text)}</div></div>`;
  }

  function renderDashboard(res, pubInput) {
    const { meta, demand, tariff, selected: sel, dualContract: dc, bestCabinetN, cabinetRows, sensitivity, cashflow } = res;
    const isInt = meta.isInternal;
    const sharePct = Math.round(meta.clientShare * 100);
    const siteLabel = pubInput.siteName || '未命名評估案場';
    const toolTitle = state.baseParams.toolTitle || '儲能投資效益與 ROI 評估工具';

    populateCabinetSelect(meta);
    if (isInt && res.internalConfig && !state.overrideTouched) {
      fillOverrideInputs(res.internalConfig);
    }

    document.title = `${siteLabel}｜${toolTitle}`;
    $('printSiteTitle').textContent = `${siteLabel}｜儲能系統投資效益專屬評估報告`;
    const metaParts = [];
    if (pubInput.clientContact) metaParts.push(`評估窗口：${pubInput.clientContact}`);
    if (pubInput.salesOwner) metaParts.push(`評估顧問：${pubInput.salesOwner}`);
    if (pubInput.quoteNo) metaParts.push(`單號：${pubInput.quoteNo}`);
    if (pubInput.notes) metaParts.push(`備註：${pubInput.notes}`);
    $('printDate').textContent = `產出日期：${new Date().toLocaleDateString('zh-TW')}${pubInput.quoteNo ? `\n單號：${pubInput.quoteNo}` : ''}`;
    $('printMetaLine').textContent = `馳諾瓦科技 Zerova Technologies｜${tariff.label}${isInt ? '（內部完整版）' : '（客戶簡報版）'}`;

    const strip = $('clientMetaStrip');
    if (metaParts.length > 0) {
      strip.textContent = metaParts.join(' ｜ ');
      strip.classList.remove('hidden');
    } else {
      strip.classList.add('hidden');
    }

    if (state.inputMode === 'seasonal') renderAlert('seasonalAlert', demand.alertType, demand.alertText);
    if (state.inputMode === 'single') renderAlert('singleAlert', demand.alertType, demand.alertText);
    if (state.inputMode === 'monthly12') $('monthlyAggSummary').textContent = demand.monthlySummary;

    $('resSiteName').textContent = siteLabel;
    const cb = $('resCredBadge');
    cb.textContent = demand.credText;
    cb.className = 'badge ' + (demand.credLevel === 'warn' ? 'badge-warn' : 'badge-blue');
    const tb = $('resThresholdBadge');
    if (demand.targetCc < 800) {
      tb.textContent = '低於 800 kW 門檻';
      tb.className = 'badge badge-green';
    } else {
      tb.textContent = `契約 ${fmtNum(demand.targetCc)} kW（≥ 800 kW）`;
      tb.className = 'badge badge-blue';
    }
    $('resOverWarnBadge').classList.toggle('hidden', demand.hasDlb || demand.targetCc >= demand.maxKw);
    $('resBasisSummary').textContent =
      `年總用電 ${(demand.totKwh / 10000).toFixed(1)} 萬度｜尖峰佔比 ${demand.peakPct.toFixed(1)}%｜基準年電費 ${fmtWan(demand.baseTotal)}`;

    const isAuto = ($('cabinetSelect').value || 'auto') === 'auto';
    $('kpiConfig').textContent = `${sel.n} 櫃${isAuto ? ' ★' : ''}`;
    $('kpiConfigSub').textContent = `${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh（尖峰移轉 ${sel.transferPct.toFixed(1)}%）`;

    $('kpiRevLabel').textContent = demand.includeAncillary ? '年度複合總效益' : '純表後年節費 (TOU+CC)';
    $('kpiRev').textContent = fmtWan(sel.totalRev);
    const billCutPct = demand.baseTotal > 0 ? ((sel.touSav + sel.ccSav + sel.adr) / demand.baseTotal) * 100 : 0;
    $('kpiRevSub').textContent = demand.includeAncillary
      ? `台電電費單減少約 ${billCutPct.toFixed(1)}% ＋ 聚合交易`
      : `台電電費單減少約 ${billCutPct.toFixed(1)}%`;

    if (isInt) {
      $('kpiRoi').textContent = sel.totalRev > 0 ? `${sel.roiPct.toFixed(1)}%` : '—';
      $('kpiRoiSub').textContent = `回收期 ${sel.paybackYr ? sel.paybackYr.toFixed(2) + ' 年' : '—'}｜CAPEX ${fmtWan(sel.capex, 0)}`;
    } else {
      $('kpiBillCutVal').textContent = `${billCutPct.toFixed(1)}%`;
      $('kpiBillCutSub').textContent = demand.includeAncillary ? '含 ADR 帳單扣減' : '純表後套利與降契約';
    }

    $('kpiClientLabel').textContent = `客戶零出資年分潤（${sharePct}%）`;
    $('kpiClient').textContent = fmtWan(sel.clientShare);
    const clientCutPct = demand.baseTotal > 0 ? (sel.clientShare / demand.baseTotal) * 100 : 0;
    $('kpiClientSub').textContent = `總電費實質降幅約 ${clientCutPct.toFixed(1)}%｜零出資即享`;

    state.quickCc = { aggCc: dc.aggCc, conCc: dc.conCc };
    $('ccMaxRef').textContent = `依據最高需量 ${fmtNum(Math.round(demand.maxKw))} kW（夏月 ${fmtNum(Math.round(demand.sMax))} / 非夏月 ${fmtNum(Math.round(demand.nsMax))} kW）推算`;
    $('ccAggKw').textContent = `${fmtNum(dc.aggCc)} kW`;
    $('ccAggBadge').textContent = dc.aggCc < 800 ? '避開 800 kW 門檻' : '較積極降載';
    $('ccAggNote').textContent = demand.hasDlb ? '已開啟充電樁 DLB 限流，降低尖峰尾段超約風險' : '建議搭配充電樁 DLB 限流以防瞬時超約';
    $('ccAggSave').textContent = fmtWan(dc.agg.ccSav);
    $('ccAggTot').textContent = fmtWan(dc.agg.totalRev);
    if (isInt) $('ccAggRoi').textContent = `${dc.agg.roiPct.toFixed(1)}% / ${dc.agg.paybackYr ? dc.agg.paybackYr.toFixed(2) : '—'} 年`;
    $('ccAggClient').textContent = fmtWan(dc.agg.clientShare);

    $('ccConKw').textContent = `${fmtNum(dc.conCc)} kW`;
    $('ccConBadge').textContent = dc.conCc >= 800 ? '免限流裕度充沛' : '中度降載';
    $('ccConNote').textContent = `相較積極方案基本費差約 ${fmtWan(dc.agg.ccSav - dc.con.ccSav)}/年，換取更高安全裕度`;
    $('ccConSave').textContent = fmtWan(dc.con.ccSav);
    $('ccConTot').textContent = fmtWan(dc.con.totalRev);
    if (isInt) $('ccConRoi').textContent = `${dc.con.roiPct.toFixed(1)}% / ${dc.con.paybackYr ? dc.con.paybackYr.toFixed(2) : '—'} 年`;
    $('ccConClient').textContent = fmtWan(dc.con.clientShare);

    $('ccCardAgg').classList.toggle('active', Math.abs(demand.targetCc - dc.aggCc) < 5);
    $('ccCardCon').classList.toggle('active', Math.abs(demand.targetCc - dc.conCc) < 5);
    $('ccCardCon').classList.toggle('green-mode', Math.abs(demand.targetCc - dc.conCc) < 5);

    const bcb = $('billCheckBox');
    if (res.billCheck) {
      const d = res.billCheck.diffPct, ad = Math.abs(d);
      let cls = 'callout-green', txt = `綠燈｜計算基準 ${fmtNtd(res.billCheck.calculated)} 與實繳差 ${d >= 0 ? '+' : ''}${d.toFixed(2)}%（吻合）`;
      if (ad > 10) { cls = 'callout-red'; txt = `紅燈｜計算基準 ${fmtNtd(res.billCheck.calculated)} 與實繳差 ${d >= 0 ? '+' : ''}${d.toFixed(1)}%（請核對電價類別、度數單位或營業稅）`; }
      else if (ad > 5) { cls = 'callout-warn'; txt = `黃燈｜計算基準 ${fmtNtd(res.billCheck.calculated)} 與實繳差 ${d >= 0 ? '+' : ''}${d.toFixed(1)}%（請留意功因調整、超約費或計費月數）`; }
      bcb.innerHTML = `<div class="callout ${cls}"><div>${txt}</div></div>`;
    } else {
      bcb.innerHTML = '';
    }

    const trKva = pubInput.transformerKva;
    const chgTotal = pubInput.chargerCount * pubInput.chargerRatedKw;
    $('transformerCheck').innerHTML = trKva > 0 ? `<div class="callout callout-green"><div><strong>變壓器檢核：</strong>主變壓器 ${fmtNum(trKva)} kVA｜儲能 ${fmtNum(sel.pNom)} kW（${sel.pNom <= trKva * 0.45 ? '低壓側裕度充足，另請確認總盤預留迴路空間' : '佔比較高，建議由機電技師覆核併網容量'}）${chgTotal > 0 ? `；充電設備合計 ${fmtNum(chgTotal)} kW` : ''}。</div></div>` : '';

    $('sizingSub').textContent = `以目標契約 ${fmtNum(demand.targetCc)} kW 計算（點擊列切換配置）`;
    $('sizingChartTitle').textContent = isInt ? '多櫃數自動尋優（收益與 ROI）' : '多櫃數效益對照（總效益與移轉率）';
    $('sizingTableBody').innerHTML = cabinetRows.map(r => {
      const isBest = r.n === bestCabinetN;
      const isSel = r.n === sel.n;
      let tag = '評估中';
      if (isBest) tag = '<span class="badge badge-green">★ 推薦</span>';
      else if (r.transferPct > 97) tag = '<span class="badge badge-warn">邊際遞減</span>';
      else if (r.transferPct < 60) tag = '<span class="badge badge-blue">移轉率偏低</span>';
      return `<tr class="row-clickable ${isSel ? 'row-selected' : (isBest ? 'row-highlight' : '')}" data-cab="${r.n}">
        <td>${r.n} 櫃（${fmtNum(r.pNom)} kW / ${fmtNum(r.eNom)} kWh）</td>
        <td>${r.transferPct.toFixed(1)}%</td>
        <td>${fmtWan(r.touSav)}</td>
        <td class="internal-only">${isInt ? fmtWan(r.capex, 0) : '—'}</td>
        <td><strong>${fmtWan(r.totalRev)}</strong></td>
        <td class="internal-only">${isInt && r.totalRev > 0 ? r.roiPct.toFixed(1) + '%' : '—'}</td>
        <td class="internal-only">${isInt && r.paybackYr ? r.paybackYr.toFixed(2) + ' 年' : '—'}</td>
        <td>${tag}</td>
      </tr>`;
    }).join('');

    $('billHeaderMeta').textContent = `${sel.n} 櫃 ${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh｜契約 ${fmtNum(demand.currentCc)} → ${fmtNum(demand.targetCc)} kW`;
    const newEnergy = demand.baseEnergy - sel.touSav;
    const newBasic = demand.baseBasic - sel.ccSav;
    const pureAfter = newEnergy + newBasic;
    const billAfter = pureAfter - sel.adr;
    $('billTableBody').innerHTML = `
      <tr>
        <td>時間電價套利（流動電費）</td>
        <td>${fmtNtd(demand.baseEnergy)}</td>
        <td>${fmtNtd(newEnergy)}</td>
        <td class="text-blue"><strong>+${fmtNtd(sel.touSav)}</strong></td>
      </tr>
      <tr>
        <td>契約容量優化（基本電費）</td>
        <td>${fmtNtd(demand.baseBasic)}</td>
        <td>${fmtNtd(newBasic)}</td>
        <td class="text-blue"><strong>+${fmtNtd(sel.ccSav)}</strong></td>
      </tr>
      ${demand.overFeeYr > 0 ? `<tr>
        <td>原年度超約附加費</td>
        <td>${fmtNtd(demand.overFeeYr)}</td>
        <td>$0</td>
        <td class="text-blue"><strong>+${fmtNtd(demand.overFeeYr)}</strong></td>
      </tr>` : ''}
      <tr class="row-total">
        <td>全年電費合計（純表後）</td>
        <td>${fmtNtd(demand.baseTotal)}</td>
        <td>${fmtNtd(pureAfter)}</td>
        <td class="text-blue">+${fmtNtd(demand.baseTotal - pureAfter)}</td>
      </tr>
      ${demand.includeAncillary ? `
      <tr>
        <td>ADR 需量反應（帳單扣減）</td>
        <td>$0</td>
        <td>-${fmtNtd(sel.adr)}</td>
        <td class="text-green"><strong>+${fmtNtd(sel.adr)}</strong></td>
      </tr>
      <tr class="row-total">
        <td>台電電費單應繳總額</td>
        <td>${fmtNtd(demand.baseTotal)}</td>
        <td>${fmtNtd(billAfter)}</td>
        <td class="text-green">+${fmtNtd(demand.baseTotal - billAfter)}</td>
      </tr>
      <tr>
        <td>表後即時備轉（聚合交易收益）</td>
        <td>$0</td>
        <td>-${fmtNtd(sel.reserve)}</td>
        <td class="text-green"><strong>+${fmtNtd(sel.reserve)}</strong></td>
      </tr>
      <tr class="row-highlight">
        <td>四合一複合總效益</td>
        <td>—</td>
        <td>電費單降幅約 ${billCutPct.toFixed(1)}%</td>
        <td class="text-green"><strong>+${fmtNtd(sel.totalRev)} / 年</strong></td>
      </tr>` : ''}
    `;

    if (isInt) {
      $('escoTableBody').innerHTML = `
        <tr>
          <td>建置總投資 CAPEX</td>
          <td><strong>${fmtWan(sel.capex, 1)}元</strong></td>
          <td>儲能 ${fmtWan(sel.bessCost, 0)} ＋ 機電 ${fmtWan(sel.epcTotal, 0)}</td>
          <td>—</td>
        </tr>
        <tr>
          <td>純表後收益（TOU ＋ CC）</td>
          <td>${fmtWan(sel.pureBtm)} / 年</td>
          <td>${sel.pureRoiPct.toFixed(1)}%</td>
          <td>${sel.purePaybackYr ? sel.purePaybackYr.toFixed(2) + ' 年' : '—'}</td>
        </tr>
        <tr class="row-highlight">
          <td>${demand.includeAncillary ? '四合一複合收益（含 ADR ＋ 即時備轉）' : '總評估收益（純表後）'}</td>
          <td><strong>${fmtWan(sel.totalRev)} / 年</strong></td>
          <td><strong>${sel.roiPct.toFixed(1)}%</strong></td>
          <td><strong>${sel.paybackYr ? sel.paybackYr.toFixed(2) + ' 年' : '—'}</strong></td>
        </tr>
        <tr>
          <td class="text-blue">客戶零出資年分潤（${sharePct}%）</td>
          <td class="text-blue"><strong>${fmtWan(sel.clientShare)} / 年</strong></td>
          <td class="text-blue">總電費降幅約 ${clientCutPct.toFixed(1)}%</td>
          <td class="text-blue">零出資即享</td>
        </tr>
        <tr>
          <td>ESCO 服務商年收益（${100 - sharePct}%）</td>
          <td>${fmtWan(sel.escoShare)} / 年</td>
          <td>${sel.escoRoi.toFixed(1)}%</td>
          <td>${sel.escoPb ? sel.escoPb.toFixed(2) + ' 年' : '—'}</td>
        </tr>
      `;
    }

    $('sensitivityGrid').innerHTML = [
      { lbl: '保守（尖峰 −15%）', row: sensitivity.low, cls: '', valCls: '' },
      { lbl: '基準（目前輸入）', row: sensitivity.base, cls: 'base', valCls: 'text-blue' },
      { lbl: '樂觀（尖峰 +15%）', row: sensitivity.high, cls: '', valCls: 'text-green' }
    ].map(c => `<div class="sens-card ${c.cls}">
      <div class="s-lbl">${c.lbl}</div>
      <div class="s-val ${c.valCls}">${fmtWan(c.row.totalRev)}</div>
      <div class="s-sub">${isInt ? `ROI ${c.row.roiPct.toFixed(1)}%｜` : ''}移轉 ${c.row.transferPct.toFixed(0)}%</div>
    </div>`).join('');

    renderRevenueChart(sel, demand.includeAncillary);
    renderSizingChart(cabinetRows, bestCabinetN, sel.n, isInt);
    renderCashflowChart(cashflow, meta);
    renderTariffRef(tariff);
  }

  // =========================================================
  // Inline SVG Charts
  // =========================================================
  function renderRevenueChart(sel, includeAncillary) {
    $('revTotalBadge').textContent = fmtWan(sel.totalRev) + ' / 年';
    $('revFootnote').textContent = `註：${sel.n} 櫃 ${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh（已計入系統往返效率損耗）；ADR 與表後即時備轉為市場保守推估值。`;

    const items = [
      { label: 'TOU 時間電價套利', sub: `尖峰移轉率 ${sel.transferPct.toFixed(1)}%`, val: sel.touSav, color: '#0052cc' },
      { label: 'CC 契約容量優化', sub: '基本電費年節省', val: sel.ccSav, color: '#3b82f6' }
    ];
    if (includeAncillary) {
      items.push({ label: '表後即時備轉收益', sub: '聚合交易平台保守估算', val: sel.reserve, color: '#059669' });
      items.push({ label: 'ADR 需量交易平台', sub: '需量反應帳單扣減估算', val: sel.adr, color: '#10b981' });
    }
    const maxV = Math.max(sel.totalRev, 1);
    const trackBg = cssVar('--bg-subtle'), txtC = cssVar('--text'), softC = cssVar('--text-soft');
    const rowH = 56, svgH = items.length * rowH + 14;
    const g = items.map((it, idx) => {
      const y = 12 + idx * rowH;
      const pct = sel.totalRev > 0 ? (it.val / sel.totalRev) * 100 : 0;
      const barW = Math.max(0, Math.min(1, it.val / maxV)) * 220;
      return `<text x="4" y="${y + 18}" fill="${txtC}" font-size="13" font-weight="700">${it.label}</text>
        <text x="4" y="${y + 36}" fill="${softC}" font-size="10.5">${it.sub}</text>
        <rect x="148" y="${y + 11}" width="220" height="22" rx="6" fill="${trackBg}" stroke="${cssVar('--border')}" stroke-width="0.6"/>
        <rect x="148" y="${y + 11}" width="${barW.toFixed(1)}" height="22" rx="6" fill="${it.color}"/>
        <text x="378" y="${y + 22}" fill="${it.color}" font-size="13" font-weight="800">${fmtWan(it.val)}</text>
        <text x="378" y="${y + 37}" fill="${softC}" font-size="10.5">(${pct.toFixed(1)}%)</text>`;
    }).join('');
    $('chartRevenue').innerHTML = `<svg viewBox="0 0 482 ${svgH}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderSizingChart(rows, bestN, selN, isInt) {
    const W = 440, H = 238, padL = 46, padR = 42, padT = 22, padB = 34;
    const cw = W - padL - padR, ch = H - padT - padB;
    const maxRev = Math.max(...rows.map(r => r.totalRev), 1) * 1.15;
    const lineVals = rows.map(r => (isInt ? r.roiPct : r.transferPct));
    const minL = isInt ? Math.max(0, Math.floor(Math.min(...lineVals) - 2)) : 0;
    const maxL = isInt ? Math.max(minL + 4, Math.ceil(Math.max(...lineVals) + 2)) : 100;
    const txtSoft = cssVar('--text-soft'), borderC = cssVar('--border');

    let g = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (ch * i) / 4;
      const vRev = maxRev * (1 - i / 4) / 10000;
      const vL = maxL - (maxL - minL) * (i / 4);
      g += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${borderC}" stroke-dasharray="3,3" stroke-width="0.9"/>`;
      g += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="${txtSoft}" font-size="9.5">${Math.round(vRev)}萬</text>`;
      g += `<text x="${W - padR + 6}" y="${y + 4}" text-anchor="start" fill="#059669" font-size="9.5">${vL.toFixed(0)}%</text>`;
    }

    const step = cw / rows.length, barW = step * 0.56, pts = [];
    rows.forEach((r, i) => {
      const cx = padL + step * (i + 0.5);
      const bh = Math.max(0, (r.totalRev / maxRev) * ch);
      const by = padT + ch - bh;
      const fill = r.n === selN ? '#0052cc' : (r.n === bestN ? '#3b82f6' : '#94a3b8');
      const op = (r.n === selN || r.n === bestN) ? '0.95' : '0.45';
      g += `<rect x="${cx - barW / 2}" y="${by}" width="${barW}" height="${bh}" rx="4" fill="${fill}" opacity="${op}"/>`;
      g += `<text x="${cx}" y="${H - 12}" text-anchor="middle" fill="${r.n === selN ? '#0052cc' : txtSoft}" font-size="10.5" font-weight="${r.n === selN ? '800' : '600'}">${r.n}櫃${r.n === bestN ? '★' : ''}</text>`;
      const lv = isInt ? r.roiPct : r.transferPct;
      pts.push({ x: cx, y: padT + ch * (1 - (lv - minL) / (maxL - minL)), val: lv, n: r.n });
    });

    g += `<polyline fill="none" stroke="#059669" stroke-width="2.4" points="${pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`;
    pts.forEach(p => {
      g += `<circle cx="${p.x}" cy="${p.y}" r="${p.n === bestN || p.n === selN ? 5 : 3.4}" fill="#fff" stroke="#059669" stroke-width="2.2"/>`;
      if (p.n === bestN) g += `<text x="${p.x}" y="${p.y - 9}" text-anchor="middle" fill="#059669" font-size="10" font-weight="800">${p.val.toFixed(1)}%</text>`;
    });
    g += `<rect x="${padL}" y="4" width="10" height="8" rx="2" fill="#0052cc"/><text x="${padL + 14}" y="12" fill="${txtSoft}" font-size="10">年總效益（左軸）</text>`;
    g += `<line x1="${padL + 112}" y1="8" x2="${padL + 128}" y2="8" stroke="#059669" stroke-width="2.4"/><text x="${padL + 132}" y="12" fill="${txtSoft}" font-size="10">${isInt ? 'ROI %（右軸）' : '尖峰移轉率 %（右軸）'}</text>`;

    $('chartSizing').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderCashflowChart(cf, meta) {
    const isInt = meta.isInternal && Array.isArray(cf.buyCum);
    const years = cf.years || 10;
    $('cfSub').textContent = `計入電池年衰減約 ${meta.degPct}%`;

    const allVals = isInt ? [...cf.buyCum, ...cf.clientCum, 0] : [...cf.clientCum, 0];
    const minV = Math.min(...allVals), maxV = Math.max(...allVals, 1000000);
    const span = Math.max(maxV - minV, 1);
    const W = 450, H = 225, padL = 50, padR = 16, padT = 22, padB = 30;
    const cw = W - padL - padR, ch = H - padT - padB;
    const xAt = i => padL + (cw * i) / years;
    const yAt = v => padT + ch * (1 - (v - minV) / span);
    const txtSoft = cssVar('--text-soft'), borderC = cssVar('--border');

    let g = '';
    for (let k = 0; k <= 4; k++) {
      const val = minV + (span * k) / 4, y = yAt(val);
      g += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${borderC}" stroke-dasharray="3,3" stroke-width="0.8"/>`;
      g += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="${txtSoft}" font-size="9.5">${Math.round(val / 10000)}萬</text>`;
    }
    const y0 = yAt(0);
    g += `<line x1="${padL}" y1="${y0}" x2="${W - padR}" y2="${y0}" stroke="${cssVar('--text-muted')}" stroke-width="1.2"/>`;
    for (let i = 0; i <= years; i += 2) g += `<text x="${xAt(i)}" y="${H - 10}" text-anchor="middle" fill="${txtSoft}" font-size="10">Y${i}</text>`;

    if (isInt) {
      g += `<polyline fill="none" stroke="#0052cc" stroke-width="2.6" points="${cf.buyCum.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')}"/>`;
      if (cf.pbDynamic && cf.pbDynamic <= years) {
        const px = xAt(cf.pbDynamic);
        g += `<circle cx="${px}" cy="${y0}" r="5" fill="#dc2626" stroke="#fff" stroke-width="1.8"/>`;
        g += `<text x="${px}" y="${y0 - 9}" text-anchor="middle" fill="#dc2626" font-size="10" font-weight="800">${cf.pbDynamic.toFixed(1)}年回本</text>`;
      }
      g += `<line x1="${padL}" y1="9" x2="${padL + 16}" y2="9" stroke="#0052cc" stroke-width="2.6"/><text x="${padL + 20}" y="12" fill="${txtSoft}" font-size="10">買斷累計淨現金流</text>`;
      g += `<line x1="${padL + 128}" y1="9" x2="${padL + 144}" y2="9" stroke="#059669" stroke-width="2.4" stroke-dasharray="4,2"/><text x="${padL + 148}" y="12" fill="${txtSoft}" font-size="10">客戶零出資累計分潤</text>`;
      $('cfFootnote').textContent = `第 10 年累計：買斷淨利 ${fmtWan(cf.buyCum[years], 1)}元｜客戶零出資分潤 ${fmtWan(cf.clientCum[years], 1)}元｜含衰減動態回本點：${cf.pbDynamic ? cf.pbDynamic.toFixed(2) + ' 年' : '超過 10 年'}`;
    } else {
      g += `<line x1="${padL}" y1="9" x2="${padL + 16}" y2="9" stroke="#059669" stroke-width="2.6"/><text x="${padL + 20}" y="12" fill="${txtSoft}" font-size="10">客戶零出資累計分潤</text>`;
      $('cfFootnote').textContent = `10 年累計零出資分潤預估：${fmtWan(cf.clientCum[years], 1)}元（已計入電池年衰減 ${meta.degPct}%）。`;
    }
    g += `<polyline fill="none" stroke="#059669" stroke-width="2.4" ${isInt ? 'stroke-dasharray="5,3"' : ''} points="${cf.clientCum.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')}"/>`;
    $('chartCashflow').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderTariffRef(rate) {
    const lv = state.tariffs.tariffs.EV_LV_2TIER;
    const hv = state.tariffs.tariffs.EV_HV_2TIER;
    const rows = [
      ['夏月尖峰流動（6–9 月）', `${lv.pkS.toFixed(2)} 元/度`, `${hv.pkS.toFixed(4)} 元/度`, `${rate.pkS.toFixed(4)} 元/度`],
      ['夏月離峰流動（6–9 月）', `${lv.offS.toFixed(2)} 元/度`, `${hv.offS.toFixed(4)} 元/度`, `${rate.offS.toFixed(4)} 元/度`],
      ['夏月尖離峰價差', `${(lv.pkS - lv.offS).toFixed(2)} 元/度`, `${(hv.pkS - hv.offS).toFixed(3)} 元/度`, `${(rate.pkS - rate.offS).toFixed(3)} 元/度`],
      ['非夏月尖峰流動（10–5 月）', `${lv.pkNS.toFixed(2)} 元/度`, `${hv.pkNS.toFixed(4)} 元/度`, `${rate.pkNS.toFixed(4)} 元/度`],
      ['非夏月離峰流動（10–5 月）', `${lv.offNS.toFixed(2)} 元/度`, `${hv.offNS.toFixed(4)} 元/度`, `${rate.offNS.toFixed(4)} 元/度`],
      ['經常契約基本電費（夏月）', `${lv.basicS.toFixed(2)} 元/kW`, `${hv.basicS.toFixed(2)} 元/kW`, `${rate.basicS.toFixed(2)} 元/kW`],
      ['經常契約基本電費（非夏月）', `${lv.basicNS.toFixed(2)} 元/kW`, `${hv.basicNS.toFixed(2)} 元/kW`, `${rate.basicNS.toFixed(2)} 元/kW`],
      ['每戶按戶底費（月）', `${lv.meterFee.toFixed(2)} 元/月`, `${hv.meterFee.toFixed(3)} 元/月`, `${rate.meterFee.toFixed(3)} 元/月`]
    ];
    $('tariffRefBody').innerHTML = rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td><strong>${r[3]}</strong></td></tr>`).join('');
  }

  // =========================================================
  // Event Bindings & Actions
  // =========================================================
  function bindEvents() {
    $('presetSelect').addEventListener('change', e => {
      state.overrideTouched = false;
      applyTemplate(e.target.value);
      toast(`已載入：${state.templates[e.target.value].label}`);
      scheduleCalc();
    });

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => setInputMode(btn.dataset.mode));
    });

    const publicIds = [
      'siteName', 'clientContact', 'salesOwner', 'quoteNo', 'notes',
      'tariffType', 'currentContractKw', 'summerMonths', 'nonsummerMonths',
      'summerPeakKwh', 'summerOffpeakKwh', 'summerMaxKw',
      'nonsummerPeakKwh', 'nonsummerOffpeakKwh', 'nonsummerMaxKw',
      'singleMonth', 'singlePeakKwh', 'singleOffpeakKwh', 'singleMaxKw',
      'cPkS', 'cOffS', 'cPkNS', 'cOffNS', 'cBasS', 'cBasNS',
      'hasDlb', 'includeAncillary', 'cabinetSelect',
      'chargerCount', 'chargerRatedKw', 'transformerKva', 'overContractFeeYr',
      'growthRange', 'actualBillNtd'
    ];
    publicIds.forEach(id => {
      const el = $(id);
      if (!el) return;
      el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
        if (id === 'tariffType') $('customTariffBox').classList.toggle('hidden', el.value !== 'CUSTOM');
        if (id === 'currentContractKw') {
          const cur = Math.max(200, numVal('currentContractKw', 1000));
          $('targetContractRange').max = cur;
          if (numVal('targetContractRange', 600) > cur) {
            $('targetContractRange').value = cur;
            $('targetContractLabel').textContent = fmtNum(cur) + ' kW';
          }
        }
        scheduleCalc();
      });
    });

    $('targetContractRange').addEventListener('input', e => {
      $('targetContractLabel').textContent = fmtNum(Number(e.target.value)) + ' kW';
      scheduleCalc();
    });

    ['cfgUnitKw', 'cfgUnitKwh', 'cfgDod', 'cfgRte', 'cfgCv', 'cfgDeg',
      'cfgCapexPerKwh', 'cfgEpcFixedWan', 'cfgEpcPerCabWan', 'cfgOmWan',
      'cfgAdrPerKw', 'cfgResPerKw', 'cfgClientShare'].forEach(id => {
      $(id).addEventListener('input', () => {
        state.overrideTouched = true;
        scheduleCalc();
      });
    });

    // Local private params import / export / reset (browser-only, never uploaded to GitHub)
    $('btnImportParams').addEventListener('click', () => $('fileImportParams').click());
    $('fileImportParams').addEventListener('change', importLocalParams);
    $('btnExportParams').addEventListener('click', exportLocalParams);
    $('btnResetParams').addEventListener('click', resetLocalParams);

    $('monthlyTableBody').addEventListener('input', e => {
      const inp = e.target;
      if (!inp.dataset || inp.dataset.idx === undefined) return;
      const idx = Number(inp.dataset.idx), key = inp.dataset.key;
      state.monthly[idx][key] = inp.value === '' ? '' : Number(inp.value);
      scheduleCalc();
    });

    $('btnTogglePaste').addEventListener('click', () => $('pasteBox').classList.toggle('hidden'));
    $('btnCancelPaste').addEventListener('click', () => $('pasteBox').classList.add('hidden'));
    $('btnApplyPaste').addEventListener('click', () => {
      const raw = $('excelPasteArea').value.trim();
      if (!raw) return toast('請先貼上資料');
      let applied = 0;
      raw.split(/\r?\n/).filter(l => l.trim()).forEach(line => {
        const cols = line.includes('\t') ? line.trim().split('\t') : line.trim().split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
        const parts = cols.map(s => s.replace(/[^\d.]/g, ''));
        if (parts.length >= 4) {
          const m = Math.round(Number(parts[0]));
          if (m >= 1 && m <= 12) {
            state.monthly[m - 1] = { m, pk: Number(parts[1]) || 0, off: Number(parts[2]) || 0, max: Number(parts[3]) || 0 };
            applied++;
          }
        }
      });
      if (applied > 0) {
        renderMonthlyTable();
        $('pasteBox').classList.add('hidden');
        scheduleCalc();
        toast(`已匯入 ${applied} 個月份資料`);
      } else {
        toast('無法辨識格式，請確認欄位順序：月份 尖峰 離峰 需量');
      }
    });

    $('ccCardAgg').addEventListener('click', () => selectQuickContract(state.quickCc.aggCc));
    $('ccCardCon').addEventListener('click', () => selectQuickContract(state.quickCc.conCc));

    $('sizingTableBody').addEventListener('click', e => {
      const tr = e.target.closest('tr[data-cab]');
      if (!tr) return;
      $('cabinetSelect').value = tr.dataset.cab;
      scheduleCalc();
    });

    $('btnBackToEdit').addEventListener('click', () => {
      state.presentationMode = false;
      syncModeClasses();
    });

    $('btnViewToggle').addEventListener('click', () => {
      state.isInternal = !state.isInternal;
      syncModeClasses();
      scheduleCalc();
      toast(state.isInternal ? '已切換至內部業務版' : '已切換至客戶簡報版');
    });

    $('btnShareLink').addEventListener('click', copyClientShareLink);
    $('btnExportJson').addEventListener('click', exportJson);
    $('btnImportJson').addEventListener('click', () => $('fileImportJson').click());
    $('fileImportJson').addEventListener('change', importJson);
    $('btnPrintPdf').addEventListener('click', () => window.print());
    $('btnTheme').addEventListener('click', () => {
      const root = document.documentElement;
      const toDark = root.getAttribute('data-theme') !== 'dark';
      root.setAttribute('data-theme', toDark ? 'dark' : 'light');
      $('btnTheme').textContent = toDark ? '淺色' : '深色';
      if (state.lastResult) renderDashboard(state.lastResult, collectPublicInput());
    });
  }

  function selectQuickContract(cc) {
    const cur = numVal('currentContractKw', 1000);
    const val = Math.min(cur, Math.max(200, cc));
    $('targetContractRange').value = val;
    $('targetContractLabel').textContent = fmtNum(val) + ' kW';
    scheduleCalc();
  }

  function importLocalParams(ev) {
    const f = ev.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const raw = JSON.parse(reader.result);
        const allowedKeys = [
          'unitKw', 'unitKwh', 'dodPct', 'rtePct', 'cv', 'degPct',
          'capexPerKwh', 'epcFixed', 'epcPerCab', 'omYr',
          'adrPerKw', 'resPerKw', 'clientShare', 'maxCabinets'
        ];
        const clean = {};
        allowedKeys.forEach(k => {
          if (raw[k] !== undefined && Number.isFinite(Number(raw[k]))) clean[k] = Number(raw[k]);
        });
        if (Object.keys(clean).length === 0) {
          toast('檔案內未找到有效參數欄位');
          return;
        }
        state.baseParams = { ...state.baseParams, ...clean };
        state.localParamsActive = true;
        state.overrideTouched = false;
        fillOverrideInputs(state.baseParams);
        safeStorageSet(LOCAL_PARAMS_KEY, JSON.stringify(clean));
        syncModeClasses();
        scheduleCalc();
        toast('已匯入本機私有參數（僅存於此瀏覽器）');
      } catch {
        toast('參數 JSON 解析失敗，請確認檔案格式');
      }
    };
    reader.readAsText(f);
    ev.target.value = '';
  }

  function exportLocalParams() {
    const cfg = readAllCfgInputs();
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'private-params.local.json';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已匯出 private-params.local.json（已加入 .gitignore）');
  }

  async function resetLocalParams() {
    safeStorageRemove(LOCAL_PARAMS_KEY);
    state.localParamsActive = false;
    state.overrideTouched = false;
    try {
      state.baseParams = await fetchJson('./data/default-params.json');
    } catch {
      state.baseParams = window.ZerovaCalc.FALLBACK_PUBLIC.defaultParams;
    }
    fillOverrideInputs(state.baseParams);
    syncModeClasses();
    scheduleCalc();
    toast('已清除本機私有參數，恢復預設值');
  }

  async function copyClientShareLink() {
    const pubInput = collectPublicInput();
    const hash = '#case=' + encodeSharePayload(pubInput);
    const url = window.location.origin + window.location.pathname + hash;
    try {
      await navigator.clipboard.writeText(url);
      toast('已複製客戶專屬分析頁連結（預設以簡報版開啟）');
    } catch {
      window.prompt('請複製下方客戶專屬連結：', url);
    }
  }

  function exportJson() {
    const payload = {
      meta: { tool: 'ZEROVA_BESS_ROI_GHPAGES', version: '1.0.0', exportedAt: new Date().toISOString() },
      site_input: collectPublicInput()
    };
    const safeName = (payload.site_input.siteName || 'client_site').replace(/[^\w\u4e00-\u9fff-]+/g, '_');
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${safeName}_ROI_params.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已匯出案場 JSON 參數檔');
  }

  function importJson(ev) {
    const f = ev.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        const inp = data.site_input || data.site_input_required || data;
        applyInputObject(inp);
        scheduleCalc();
        toast('已匯入 JSON 案場參數');
      } catch {
        toast('JSON 解析失敗，請確認檔案格式');
      }
    };
    reader.readAsText(f);
    ev.target.value = '';
  }

  bootstrap();
})();
