/**
 * ZEROVA BESS ROI Calculator — Frontend UI Controller (GitHub Pages Static Edition v2)
 * ------------------------------------------------------------------------------------
 * 計算公式已完全抽離至 assets/calc-engine.js；
 * 電價、範本與預設參數獨立於 data/*.json；
 * index.html 僅含乾淨的頁面結構與欄位 ID，不包含計算公式。
 */

(function () {
  const LOCAL_PARAMS_KEY = 'zerova_bess_roi_private_params_v2';

  const state = {
    tariffs: null,
    templates: null,
    baseParams: null,
    localParamsActive: false,
    costMode: 'per_kwh',
    manualContractKw: null,
    isInternal: true,
    presentationMode: false,
    lastResult: null,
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

  function safeStorageGet(k) { try { return window.localStorage.getItem(k); } catch { return null; } }
  function safeStorageSet(k, v) { try { window.localStorage.setItem(k, v); return true; } catch { return false; } }
  function safeStorageRemove(k) { try { window.localStorage.removeItem(k); } catch {} }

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
  // Bootstrap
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

    const savedRaw = safeStorageGet(LOCAL_PARAMS_KEY);
    if (savedRaw) {
      try {
        state.baseParams = { ...state.baseParams, ...JSON.parse(savedRaw) };
        state.localParamsActive = true;
      } catch {
        safeStorageRemove(LOCAL_PARAMS_KEY);
      }
    }

    $('appBrandTitle').textContent = `${state.baseParams.brandName || 'ZEROVA'} ${state.baseParams.toolTitle || '儲能投資效益與 ROI 評估工具'}`;
    $('appBrandSubtitle').textContent = state.baseParams.toolSubtitle || '通用版表後儲能 ROI 試算｜800kW 起自動契約容量尋優';

    fillParamInputs(state.baseParams);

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
      applyTemplate('ev_fleet_demo');
    }

    syncModeClasses();
    syncTariffLabels();
    bindEvents();
    triggerCalc();
  }

  function setCostMode(mode, trigger = false) {
    state.costMode = mode === 'per_cab' ? 'per_cab' : 'per_kwh';
    document.querySelectorAll('.seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.costmode === state.costMode);
    });
    $('costPerKwhField').classList.toggle('hidden', state.costMode !== 'per_kwh');
    $('costPerCabField').classList.toggle('hidden', state.costMode !== 'per_cab');
    if (trigger) scheduleCalc();
  }

  function fillParamInputs(cfg) {
    if (!cfg) return;
    $('cfgUnitKw').value = cfg.unitKw ?? 125;
    $('cfgUnitKwh').value = cfg.unitKwh ?? 261;
    setCostMode(cfg.costMode || 'per_kwh', false);
    $('cfgCostPerKwh').value = cfg.costPerKwh ?? 10000;
    $('cfgBuildCostPerCabWan').value = cfg.buildCostPerCabWan ?? 361;
    $('cfgEpcFixedWan').value = (cfg.epcFixed ?? 5000000) / 10000;
    $('cfgOmWan').value = (cfg.omYr ?? 0) / 10000;
    $('cfgDod').value = cfg.dodPct ?? 90;
    $('cfgRte').value = cfg.rtePct ?? 88;
    $('cfgCv').value = cfg.cv ?? 0.20;
    $('cfgDeg').value = cfg.degPct ?? 2.5;
    $('cfgAdrPerKw').value = cfg.adrPerKw ?? 400;
    $('cfgResPerKw').value = cfg.resPerKw ?? 500;
    $('cfgShaveFactor').value = cfg.shaveFactor ?? 0.60;
    $('cfgMaxCab').value = cfg.maxCabinets ?? 8;
    $('cfgClientShare').value = Math.round((cfg.clientShare ?? 0.15) * 100);
    $('clientShareLabel').textContent = $('cfgClientShare').value + '%';
    $('cfgAllowPenalty').checked = Boolean(cfg.allowPenaltyOpt);
  }

  function readAllCfgInputs() {
    return {
      unitKw: numVal('cfgUnitKw', 125),
      unitKwh: numVal('cfgUnitKwh', 261),
      costMode: state.costMode,
      costPerKwh: numVal('cfgCostPerKwh', 10000),
      buildCostPerCabWan: numVal('cfgBuildCostPerCabWan', 361),
      epcFixed: numVal('cfgEpcFixedWan', 500) * 10000,
      omYr: numVal('cfgOmWan', 0) * 10000,
      dodPct: numVal('cfgDod', 90),
      rtePct: numVal('cfgRte', 88),
      cv: numVal('cfgCv', 0.20),
      degPct: numVal('cfgDeg', 2.5),
      adrPerKw: numVal('cfgAdrPerKw', 400),
      resPerKw: numVal('cfgResPerKw', 500),
      shaveFactor: numVal('cfgShaveFactor', 0.60),
      maxCabinets: numVal('cfgMaxCab', 8),
      clientShare: numVal('cfgClientShare', 15) / 100,
      allowPenaltyOpt: $('cfgAllowPenalty').checked
    };
  }

  function syncModeClasses() {
    document.body.classList.toggle('client-mode', !state.isInternal);
    document.body.classList.toggle('client-presentation', state.presentationMode);
    $('kpiClientShareCard').classList.toggle('hidden', state.isInternal);
    $('btnBackToEdit').classList.toggle('hidden', !state.presentationMode);

    const viewBtn = $('btnViewToggle');
    viewBtn.textContent = state.isInternal ? '客戶簡報版' : '內部業務版';
    viewBtn.classList.toggle('active', !state.isInternal);

    $('backendCfgHint').textContent = state.localParamsActive
      ? '目前已套用「本機瀏覽器私有參數」（僅存於此裝置，不上傳 GitHub）。'
      : '目前讀取公開 data/default-params.json 參考值；真實底價建議改用「匯入本機參數 JSON」載入。';

    const badge = $('engineModeBadge');
    if (state.localParamsActive) {
      badge.textContent = '已載入本機私有參數';
      badge.className = 'badge badge-green';
    } else {
      badge.textContent = 'GitHub Pages 靜態版';
      badge.className = 'badge badge-blue';
    }
  }

  function syncTariffLabels() {
    const key = $('tariffType').value;
    const t = state.tariffs.tariffs[key];
    if (!t) return;
    $('lblSummerPeak').textContent = t.pkLabelS || '夏月尖峰總度數';
    $('lblSummerOff').textContent = t.offLabelS || '夏月離峰總度數';
    $('lblNonsummerPeak').textContent = t.pkLabelNS || '非夏月尖峰總度數';
    $('lblNonsummerOff').textContent = t.offLabelNS || '非夏月離峰總度數';
    $('summerPeriodHint').textContent = t.periodHintS || '';
    $('nonsummerPeriodHint').textContent = t.periodHintNS || '';

    const is3 = t.tiers === 3;
    $('summerSemiField').classList.toggle('hidden', !is3);
    if (is3 && t.semiLabelS) $('lblSummerSemi').textContent = t.semiLabelS;

    const alertBox = $('tariffRefAlert');
    if (t.isReference) {
      alertBox.innerHTML = `<div class="callout callout-warn" style="margin-top:-2px;margin-bottom:8px;"><div>${escapeHtml(t.note)}</div></div>`;
    } else {
      alertBox.innerHTML = '';
    }
  }

  // =========================================================
  // Form Read / Apply
  // =========================================================
  function collectPublicInput() {
    return {
      siteName: $('siteName').value.trim(),
      tariffType: $('tariffType').value,
      currentContractKw: numVal('currentContractKw', 1000),
      summerMonth: numVal('summerMonth', 7),
      summerPeakKwh: numVal('summerPeakKwh', 0),
      summerSemiKwh: numVal('summerSemiKwh', 0),
      summerOffpeakKwh: numVal('summerOffpeakKwh', 0),
      summerMaxKw: numVal('summerMaxKw', 0),
      nonsummerMonth: numVal('nonsummerMonth', 10),
      nonsummerPeakKwh: numVal('nonsummerPeakKwh', 0),
      nonsummerOffpeakKwh: numVal('nonsummerOffpeakKwh', 0),
      nonsummerMaxKw: numVal('nonsummerMaxKw', 0),
      hasDlb: $('hasDlb').checked,
      includeAncillary: $('includeAncillary').checked,
      cabinetSelect: $('cabinetSelect').value || 'auto',
      manualContractKw: state.manualContractKw
    };
  }

  function applyInputObject(p) {
    if (!p) return;
    $('siteName').value = p.siteName ?? '';
    $('tariffType').value = state.tariffs.tariffs[p.tariffType] ? p.tariffType : 'EV_HV_2TIER';
    $('currentContractKw').value = p.currentContractKw ?? 1000;
    $('summerMonth').value = p.summerMonth ?? 7;
    $('summerPeakKwh').value = p.summerPeakKwh ?? 0;
    $('summerSemiKwh').value = p.summerSemiKwh ?? 0;
    $('summerOffpeakKwh').value = p.summerOffpeakKwh ?? 0;
    $('summerMaxKw').value = p.summerMaxKw ?? 0;
    $('nonsummerMonth').value = p.nonsummerMonth ?? 10;
    $('nonsummerPeakKwh').value = p.nonsummerPeakKwh ?? 0;
    $('nonsummerOffpeakKwh').value = p.nonsummerOffpeakKwh ?? 0;
    $('nonsummerMaxKw').value = p.nonsummerMaxKw ?? 0;
    $('hasDlb').checked = p.hasDlb !== undefined ? Boolean(p.hasDlb) : true;
    $('includeAncillary').checked = p.includeAncillary !== undefined ? Boolean(p.includeAncillary) : true;
    $('cabinetSelect').value = p.cabinetSelect || 'auto';
    state.manualContractKw = p.manualContractKw ?? null;
    syncTariffLabels();
  }

  function applyTemplate(key) {
    const t = state.templates[key];
    if (!t) return;
    $('presetSelect').value = key;
    state.manualContractKw = null;
    applyInputObject({ ...t, cabinetSelect: 'auto' });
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
  // Calculation Trigger
  // =========================================================
  function scheduleCalc() {
    clearTimeout(state.calcTimer);
    state.calcTimer = setTimeout(() => triggerCalc(), 16);
  }

  function triggerCalc() {
    const seq = ++state.calcSeq;
    const input = collectPublicInput();
    input.overrideConfig = readAllCfgInputs();

    // If client mode, avoid passing advanced overrides
    if (!state.isInternal) {
      input.overrideConfig = {
        unitKw: numVal('cfgUnitKw', 125),
        unitKwh: numVal('cfgUnitKwh', 261),
        costMode: state.costMode,
        costPerKwh: numVal('cfgCostPerKwh', 10000),
        buildCostPerCabWan: numVal('cfgBuildCostPerCabWan', 361)
      };
    }

    $('clientShareLabel').textContent = $('cfgClientShare').value + '%';

    const result = window.ZerovaCalc.calculate(input, state.baseParams, state.tariffs, {
      isInternal: state.isInternal,
      modeLabel: 'STATIC_PAGES_V2'
    });
    if (seq !== state.calcSeq) return;
    state.lastResult = result;
    renderDashboard(result, input);
  }

  // =========================================================
  // Render Dashboard
  // =========================================================
  function renderDashboard(res, pubInput) {
    const { meta, tariff, demand, bestCabinetN, bestCombo, selected: sel, cabinetRows, ccSweep, sensitivity, cashflow } = res;
    const isInt = meta.isInternal;
    const sharePct = Math.round(meta.clientShare * 100);
    const siteLabel = pubInput.siteName || '未命名評估案場';
    const toolTitle = state.baseParams.toolTitle || '儲能投資效益與 ROI 評估工具';
    const epcWan = (state.isInternal ? numVal('cfgEpcFixedWan', 500) : (state.baseParams.epcFixed ?? 5000000) / 10000);

    populateCabinetSelect(meta);

    // Formula preview line
    if (meta.costMode === 'per_kwh') {
      const unitCost = numVal('cfgCostPerKwh', 10000);
      const cabWan = (meta.unitKwh * unitCost) / 10000;
      $('capexFormulaPreview').textContent = `單櫃設備 ${cabWan.toFixed(1)} 萬（${meta.unitKwh} 度 × ${fmtNum(unitCost)} 元）${epcWan > 0 ? ` ＋ 固定機電 ${fmtNum(epcWan)} 萬` : ''}`;
    } else {
      const cabWan = numVal('cfgBuildCostPerCabWan', 361);
      $('capexFormulaPreview').textContent = `總建置成本 = 櫃數 × ${fmtNum(cabWan, 1)} 萬/櫃${epcWan > 0 ? ` ＋ 固定機電 ${fmtNum(epcWan)} 萬` : ''}`;
    }

    // Input alerts
    $('twoMonthAlerts').innerHTML = demand.alerts.map(a => {
      const cls = a.type === 'danger' ? 'callout-red' : 'callout-warn';
      return `<div class="callout ${cls}"><div>${escapeHtml(a.text)}</div></div>`;
    }).join('');

    // Print & page title (ONLY siteName!)
    document.title = `${siteLabel}｜${toolTitle}`;
    $('printSiteTitle').textContent = `${siteLabel}｜儲能投資效益評估報告`;
    $('printDate').textContent = `產出日期：${new Date().toLocaleDateString('zh-TW')}`;
    $('printMetaLine').textContent = `馳諾瓦科技 Zerova Technologies｜${tariff.label}${isInt ? '（內部完整版）' : '（客戶簡報版）'}`;

    // Status Banner
    $('resSiteName').textContent = siteLabel;
    $('resTariffBadge').textContent = tariff.label;
    $('resBestComboBadge').textContent = `最佳組合：${bestCombo.n} 櫃 + 契約 ${fmtNum(bestCombo.cc)} kW`;
    $('resPenaltyWarnBadge').classList.toggle('hidden', sel.penaltyYr <= 0.01);
    $('resBasisSummary').textContent =
      `代表月：夏 ${demand.sM} 月 / 非夏 ${demand.nsM} 月｜年化用電 ${(demand.totKwh / 10000).toFixed(1)} 萬度｜尖峰${tariff.tiers === 3 ? '含半尖峰' : ''}佔比 ${demand.peakPct.toFixed(1)}%｜基準年電費 ${fmtWan(demand.baseTotal)}`;

    // KPI Cards
    const isAutoCab = ($('cabinetSelect').value || 'auto') === 'auto';
    $('kpiConfig').textContent = `${sel.n} 櫃${isAutoCab && sel.n === bestCabinetN ? ' ★' : ''}`;
    $('kpiConfigSub').textContent = `${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh（移轉 ${sel.transferPct.toFixed(1)}%）`;

    $('kpiCc').textContent = `${fmtNum(sel.cc)} kW`;
    $('kpiCcSub').textContent = sel.penaltyYr > 0.01
      ? `由 ${fmtNum(demand.currentCc)} kW 調降｜預估超約 ${fmtNum(Math.round(sel.maxOverKw))} kW`
      : `由 ${fmtNum(demand.currentCc)} kW 調降｜預估零超約`;

    $('kpiRevLabel').textContent = demand.includeAncillary ? '年度複合總效益' : '純表後年節費 (TOU+CC)';
    $('kpiRev').textContent = fmtWan(sel.totalRev);
    const billCutPct = demand.baseTotal > 0 ? ((sel.touSav + sel.ccNetSav + sel.adr) / demand.baseTotal) * 100 : 0;
    $('kpiRevSub').textContent = demand.includeAncillary
      ? `台電電費單減少約 ${billCutPct.toFixed(1)}% ＋ 聚合交易`
      : `台電電費單減少約 ${billCutPct.toFixed(1)}%`;

    if (isInt) {
      $('kpiRoi').textContent = sel.totalRev > 0 ? `${sel.roiPct.toFixed(1)}%` : '—';
      $('kpiRoiSub').textContent = `回收期 ${sel.paybackYr ? sel.paybackYr.toFixed(2) + ' 年' : '—'}｜CAPEX ${fmtWan(sel.capex, 0)}`;
    } else {
      $('kpiClientShareLabel').textContent = `客戶零出資年分潤（${sharePct}%）`;
      $('kpiClientShare').textContent = fmtWan(sel.clientShare);
      const clientCutPct = demand.baseTotal > 0 ? (sel.clientShare / demand.baseTotal) * 100 : 0;
      $('kpiClientShareSub').textContent = `總電費實質降幅約 ${clientCutPct.toFixed(1)}%`;
    }

    // Bloated existing contract callout
    const bloatBox = $('bloatedCcAlert');
    if (demand.isBloatedContract && demand.passiveCcSav > 10000) {
      bloatBox.innerHTML = `<div class="callout callout-blue" style="margin-top:0;margin-bottom:16px;"><div><strong>契約結構提醒：</strong>現行契約 ${fmtNum(demand.currentCc)} kW 明顯高於代表月份最高需量 ${fmtNum(Math.round(demand.maxKw))} kW；建議降載節費中，約 <strong>${fmtWan(demand.passiveCcSav)}/年</strong> 係來自調整既有過高契約至 800 kW（或原峰值級距），其餘為儲能削峰效益。</div></div>`;
    } else if (meta.belowHvWarning) {
      bloatBox.innerHTML = `<div class="callout callout-warn" style="margin-top:0;margin-bottom:16px;"><div><strong>高壓門檻提醒：</strong>目前輸入現行契約 ${fmtNum(demand.currentCc)} kW 低於台電高壓供電常見下限 100 kW，已直接以現行契約評估。</div></div>`;
    } else {
      bloatBox.innerHTML = '';
    }

    // CC Optimization badge & reset button
    $('ccOptBadge').textContent = state.manualContractKw !== null
      ? `已鎖定 ${fmtNum(sel.cc)} kW`
      : `最佳契約 ${fmtNum(demand.optimalCcForSelN)} kW`;
    $('btnResetCc').classList.toggle('hidden', state.manualContractKw === null);
    $('ccSweepNote').textContent =
      `針對目前 ${sel.n} 櫃（${fmtNum(sel.pNom)} kW），預估削峰後夏月 ${fmtNum(Math.round(sel.sShaved))} kW / 非夏月 ${fmtNum(Math.round(sel.nsShaved))} kW（最低離峰補電需求約 ${fmtNum(Math.round(sel.chgFloor))} kW）。`;

    // Sizing Table (1..maxCabinets, each showing its best cc <= 800kW)
    $('sizingSub').textContent = `每組櫃數均已自 ${fmtNum(meta.ccStart)} kW 往下掃描至 100 kW，選出最佳契約容量（點擊列切換）`;
    $('sizingChartTitle').textContent = isInt ? '多櫃數自動尋優（各取最佳契約與 ROI）' : '多櫃數效益對照（各取最佳契約）';
    $('sizingTableBody').innerHTML = cabinetRows.map(r => {
      const isBest = r.n === bestCabinetN;
      const isSel = r.n === sel.n;
      let tag = '評估中';
      if (isBest) tag = '<span class="badge badge-green">★ 最佳 ROI</span>';
      else if (r.transferPct > 97) tag = '<span class="badge badge-warn">邊際遞減</span>';
      else if (r.penaltyYr > 0.01) tag = '<span class="badge badge-warn">仍有超約</span>';
      return `<tr class="row-clickable ${isSel ? 'row-selected' : (isBest ? 'row-highlight' : '')}" data-cab="${r.n}">
        <td>${r.n} 櫃（${fmtNum(r.pNom)} kW / ${fmtNum(r.eNom)} kWh）</td>
        <td><strong>${fmtNum(r.cc)} kW</strong></td>
        <td>${r.transferPct.toFixed(1)}%</td>
        <td>${fmtWan(r.touSav)}</td>
        <td>${fmtWan(r.ccNetSav)}</td>
        <td class="internal-only">${isInt ? fmtWan(r.capex, 0) : '—'}</td>
        <td><strong>${fmtWan(r.totalRev)}</strong></td>
        <td class="internal-only">${isInt ? r.roiPct.toFixed(1) + '%' : '—'}</td>
        <td class="internal-only">${isInt && r.paybackYr ? r.paybackYr.toFixed(2) + ' 年' : '—'}</td>
        <td>${tag}</td>
      </tr>`;
    }).join('');

    // CC Sweep Table (800 -> 100 kW for selected cabinet count)
    $('ccTableMeta').textContent = `目前檢視：${sel.n} 櫃（${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh），點擊列可手動試算該契約`;
    $('ccTableBody').innerHTML = ccSweep.map(o => {
      const isOpt = o.cc === demand.optimalCcForSelN;
      const isSel = o.cc === sel.cc;
      const penFlag = o.penaltyYr > 0.01;
      let status = '<span class="badge badge-blue">零超約</span>';
      if (isOpt && !penFlag) status = '<span class="badge badge-green">★ 最佳契約</span>';
      else if (isOpt && penFlag) status = '<span class="badge badge-warn">★ 最佳(含超約)</span>';
      else if (penFlag) status = `<span class="badge badge-red">超約 ${fmtNum(Math.round(o.maxOverKw))}kW</span>`;
      return `<tr class="row-clickable ${isSel ? 'row-selected' : (isOpt ? 'row-highlight' : '')}" data-cc="${o.cc}">
        <td>${fmtNum(o.cc)} kW</td>
        <td>夏 ${fmtNum(Math.round(o.sShaved))} / 非夏 ${fmtNum(Math.round(o.nsShaved))}</td>
        <td>${fmtWan(o.ccGrossSav)}</td>
        <td class="${penFlag ? 'text-red' : ''}">${penFlag ? '-' + fmtWan(o.penaltyYr) : '$0'}</td>
        <td><strong>${fmtWan(o.ccNetSav)}</strong></td>
        <td>${fmtWan(o.totalRev)}</td>
        <td class="internal-only">${isInt ? o.roiPct.toFixed(1) + '%' : '—'}</td>
        <td>${status}</td>
      </tr>`;
    }).join('');

    // Bill Before/After Table
    $('billHeaderMeta').textContent = `${sel.n} 櫃 ${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh｜契約 ${fmtNum(demand.currentCc)} → ${fmtNum(sel.cc)} kW`;
    const newEnergy = demand.baseEnergy - sel.touSav;
    const newBasicNoPen = demand.baseBasic - sel.ccGrossSav;
    const pureAfter = newEnergy + newBasicNoPen + sel.penaltyYr;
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
        <td>${fmtNtd(newBasicNoPen)}</td>
        <td class="text-blue"><strong>+${fmtNtd(sel.ccGrossSav)}</strong></td>
      </tr>
      ${sel.penaltyYr > 0.01 ? `<tr>
        <td>預估年度超約附加費（2×/3×）</td>
        <td>$0</td>
        <td class="text-red">${fmtNtd(sel.penaltyYr)}</td>
        <td class="text-red">-${fmtNtd(sel.penaltyYr)}</td>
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

    // ESCO Internal Table
    if (isInt) {
      const clientCutPct = demand.baseTotal > 0 ? (sel.clientShare / demand.baseTotal) * 100 : 0;
      $('escoTableBody').innerHTML = `
        <tr>
          <td>建置總投資 CAPEX</td>
          <td><strong>${fmtWan(sel.capex, 1)}元</strong></td>
          <td>設備 ${fmtWan(sel.equipCost, 0)}${sel.epcFixed > 0 ? ` ＋ 固定機電 ${fmtWan(sel.epcFixed, 0)}` : ''}</td>
          <td>—</td>
        </tr>
        <tr>
          <td>純表後收益（TOU ＋ 淨 CC）</td>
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

    // Sensitivity Cards
    $('sensitivityGrid').innerHTML = [
      { lbl: '保守（尖峰 −15%）', row: sensitivity.low, cls: '', valCls: '' },
      { lbl: '基準（目前輸入）', row: sensitivity.base, cls: 'base', valCls: 'text-blue' },
      { lbl: '樂觀（尖峰 +15%）', row: sensitivity.high, cls: '', valCls: 'text-green' }
    ].map(c => `<div class="sens-card ${c.cls}">
      <div class="s-lbl">${c.lbl}</div>
      <div class="s-val ${c.valCls}">${fmtWan(c.row.totalRev)}</div>
      <div class="s-sub">${isInt ? `ROI ${c.row.roiPct.toFixed(1)}%｜` : ''}移轉 ${c.row.transferPct.toFixed(0)}%</div>
    </div>`).join('');

    renderCcSweepChart(ccSweep, demand.optimalCcForSelN, sel.cc, isInt);
    renderSizingChart(cabinetRows, bestCabinetN, sel.n, isInt);
    renderRevenueChart(sel, demand.includeAncillary);
    renderCashflowChart(cashflow, meta);
    renderTariffRef();
  }

  // =========================================================
  // Inline SVG Charts
  // =========================================================
  function renderCcSweepChart(sweep, optCc, selCc, isInt) {
    const W = 450, H = 236, padL = 48, padR = 44, padT = 22, padB = 36;
    const cw = W - padL - padR, ch = H - padT - padB;
    const txtSoft = cssVar('--text-soft'), borderC = cssVar('--border');

    if (!sweep.length) {
      $('chartCcSweep').innerHTML = '';
      return;
    }

    const netVals = sweep.map(o => o.ccNetSav / 10000);
    const minNet = Math.min(0, ...netVals);
    const maxNet = Math.max(10, ...netVals) * 1.15;
    const spanNet = Math.max(maxNet - minNet, 1);

    const lineVals = sweep.map(o => (isInt ? o.roiPct : o.totalRev / 10000));
    const minL = Math.min(...lineVals);
    const maxL = Math.max(minL + 2, Math.max(...lineVals));
    const padLRange = (maxL - minL) * 0.18 || 1;
    const lLo = Math.floor(minL - padLRange);
    const lHi = Math.ceil(maxL + padLRange);
    const lSpan = Math.max(lHi - lLo, 1);

    const yBar = v => padT + ch * (1 - (v - minNet) / spanNet);
    const y0 = yBar(0);
    const yLine = v => padT + ch * (1 - (v - lLo) / lSpan);

    let g = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (ch * i) / 4;
      const vBar = maxNet - (spanNet * i) / 4;
      const vL = lHi - (lSpan * i) / 4;
      g += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${borderC}" stroke-dasharray="3,3" stroke-width="0.9"/>`;
      g += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="${txtSoft}" font-size="9.5">${Math.round(vBar)}萬</text>`;
      g += `<text x="${W - padR + 6}" y="${y + 4}" text-anchor="start" fill="#059669" font-size="9.5">${isInt ? vL.toFixed(0) + '%' : Math.round(vL) + '萬'}</text>`;
    }
    g += `<line x1="${padL}" y1="${y0}" x2="${W - padR}" y2="${y0}" stroke="${cssVar('--text-muted')}" stroke-width="1"/>`;

    const step = cw / sweep.length;
    const barW = Math.max(6, step * 0.58);
    const pts = [];
    sweep.forEach((o, i) => {
      const cx = padL + step * (i + 0.5);
      const v = o.ccNetSav / 10000;
      const yTop = v >= 0 ? yBar(v) : y0;
      const bh = Math.max(1, Math.abs(yBar(v) - y0));
      let fill = o.penaltyYr > 0.01 ? '#dc2626' : '#3b82f6';
      if (o.cc === selCc) fill = '#0052cc';
      else if (o.cc === optCc) fill = '#059669';
      const op = (o.cc === selCc || o.cc === optCc) ? '0.95' : (o.penaltyYr > 0.01 ? '0.45' : '0.62');
      g += `<rect x="${cx - barW / 2}" y="${yTop}" width="${barW}" height="${bh}" rx="2.5" fill="${fill}" opacity="${op}">
              <title>契約 ${o.cc} kW｜淨 CC ${v.toFixed(1)} 萬｜罰款 ${(o.penaltyYr / 10000).toFixed(1)} 萬</title>
            </rect>`;
      if (sweep.length <= 10 || i % 2 === 0 || o.cc === optCc || i === sweep.length - 1) {
        g += `<text x="${cx}" y="${H - 12}" text-anchor="middle" fill="${o.cc === optCc ? '#059669' : txtSoft}" font-size="9" font-weight="${o.cc === optCc || o.cc === selCc ? '800' : '500'}">${o.cc}</text>`;
      }
      pts.push({ x: cx, y: yLine(isInt ? o.roiPct : o.totalRev / 10000), o });
    });

    g += `<polyline fill="none" stroke="#059669" stroke-width="2.1" points="${pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`;
    pts.forEach(p => {
      if (p.o.cc === optCc || p.o.cc === selCc) {
        g += `<circle cx="${p.x}" cy="${p.y}" r="4.6" fill="#fff" stroke="${p.o.cc === optCc ? '#059669' : '#0052cc'}" stroke-width="2.2"/>`;
        if (p.o.cc === optCc) {
          g += `<text x="${p.x}" y="${Math.max(18, p.y - 8)}" text-anchor="middle" fill="#059669" font-size="9.5" font-weight="800">★${p.o.cc}kW</text>`;
        }
      }
    });

    g += `<rect x="${padL}" y="4" width="10" height="8" rx="2" fill="#3b82f6"/><text x="${padL + 14}" y="12" fill="${txtSoft}" font-size="9.5">淨 CC 節費（藍=零超約 / 紅=超約）</text>`;
    g += `<line x1="${padL + 186}" y1="8" x2="${padL + 202}" y2="8" stroke="#059669" stroke-width="2.2"/><text x="${padL + 206}" y="12" fill="${txtSoft}" font-size="9.5">${isInt ? 'ROI %' : '總效益'}</text>`;

    $('chartCcSweep').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderSizingChart(rows, bestN, selN, isInt) {
    const W = 440, H = 236, padL = 46, padR = 44, padT = 22, padB = 36;
    const cw = W - padL - padR, ch = H - padT - padB;
    const maxRev = Math.max(...rows.map(r => r.totalRev), 1) * 1.15;
    const minRev = Math.min(0, ...rows.map(r => r.totalRev));
    const revSpan = Math.max(maxRev - minRev, 1);

    const lineVals = rows.map(r => (isInt ? r.roiPct : r.transferPct));
    const minL = isInt ? Math.floor(Math.min(...lineVals) - 2) : 0;
    const maxL = isInt ? Math.max(minL + 4, Math.ceil(Math.max(...lineVals) + 2)) : 100;
    const lSpan = Math.max(maxL - minL, 1);
    const txtSoft = cssVar('--text-soft'), borderC = cssVar('--border');

    let g = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (ch * i) / 4;
      const vRev = (maxRev - (revSpan * i) / 4) / 10000;
      const vL = maxL - (lSpan * i) / 4;
      g += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${borderC}" stroke-dasharray="3,3" stroke-width="0.9"/>`;
      g += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="${txtSoft}" font-size="9.5">${Math.round(vRev)}萬</text>`;
      g += `<text x="${W - padR + 6}" y="${y + 4}" text-anchor="start" fill="#059669" font-size="9.5">${vL.toFixed(0)}%</text>`;
    }

    const step = cw / rows.length, barW = step * 0.56, pts = [];
    rows.forEach((r, i) => {
      const cx = padL + step * (i + 0.5);
      const bh = Math.max(0, ((r.totalRev - minRev) / revSpan) * ch);
      const by = padT + ch - bh;
      const fill = r.n === selN ? '#0052cc' : (r.n === bestN ? '#3b82f6' : '#94a3b8');
      const op = (r.n === selN || r.n === bestN) ? '0.95' : '0.45';
      g += `<rect x="${cx - barW / 2}" y="${by}" width="${barW}" height="${bh}" rx="4" fill="${fill}" opacity="${op}"/>`;
      g += `<text x="${cx}" y="${H - 12}" text-anchor="middle" fill="${r.n === selN ? '#0052cc' : txtSoft}" font-size="10" font-weight="${r.n === selN ? '800' : '600'}">${r.n}櫃${r.n === bestN ? '★' : ''}</text>`;
      const lv = isInt ? r.roiPct : r.transferPct;
      pts.push({ x: cx, y: padT + ch * (1 - (lv - minL) / lSpan), val: lv, n: r.n });
    });

    g += `<polyline fill="none" stroke="#059669" stroke-width="2.4" points="${pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`;
    pts.forEach(p => {
      g += `<circle cx="${p.x}" cy="${p.y}" r="${p.n === bestN || p.n === selN ? 5 : 3.4}" fill="#fff" stroke="#059669" stroke-width="2.2"/>`;
      if (p.n === bestN) g += `<text x="${p.x}" y="${Math.max(18, p.y - 9)}" text-anchor="middle" fill="#059669" font-size="10" font-weight="800">${p.val.toFixed(1)}%</text>`;
    });
    g += `<rect x="${padL}" y="4" width="10" height="8" rx="2" fill="#0052cc"/><text x="${padL + 14}" y="12" fill="${txtSoft}" font-size="10">年總效益（左軸）</text>`;
    g += `<line x1="${padL + 112}" y1="8" x2="${padL + 128}" y2="8" stroke="#059669" stroke-width="2.4"/><text x="${padL + 132}" y="12" fill="${txtSoft}" font-size="10">${isInt ? 'ROI %（右軸）' : '尖峰移轉率 %（右軸）'}</text>`;

    $('chartSizing').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderRevenueChart(sel, includeAncillary) {
    $('revTotalBadge').textContent = fmtWan(sel.totalRev) + ' / 年';
    $('revFootnote').textContent = `註：${sel.n} 櫃 ${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh（已計入系統往返效率損耗）；ADR 與表後即時備轉為市場保守推估值。`;

    const items = [
      { label: 'TOU 時間電價套利', sub: `移轉率 ${sel.transferPct.toFixed(1)}%`, val: sel.touSav, color: '#0052cc' },
      { label: 'CC 契約容量淨節費', sub: sel.penaltyYr > 0.01 ? '已扣除預估超約罰款' : '預估零超約罰款', val: sel.ccNetSav, color: '#3b82f6' }
    ];
    if (includeAncillary) {
      items.push({ label: '表後即時備轉收益', sub: '聚合交易平台保守估算', val: sel.reserve, color: '#059669' });
      items.push({ label: 'ADR 需量交易平台', sub: '需量反應帳單扣減估算', val: sel.adr, color: '#10b981' });
    }
    const maxV = Math.max(...items.map(it => Math.abs(it.val)), sel.totalRev, 1);
    const trackBg = cssVar('--bg-subtle'), txtC = cssVar('--text'), softC = cssVar('--text-soft');
    const rowH = 56, svgH = items.length * rowH + 14;
    const g = items.map((it, idx) => {
      const y = 12 + idx * rowH;
      const pct = sel.totalRev > 0 ? (it.val / sel.totalRev) * 100 : 0;
      const barW = Math.max(0, Math.min(1, Math.max(0, it.val) / maxV)) * 215;
      const col = it.val < 0 ? '#dc2626' : it.color;
      return `<text x="4" y="${y + 18}" fill="${txtC}" font-size="13" font-weight="700">${it.label}</text>
        <text x="4" y="${y + 36}" fill="${softC}" font-size="10.5">${it.sub}</text>
        <rect x="152" y="${y + 11}" width="215" height="22" rx="6" fill="${trackBg}" stroke="${cssVar('--border')}" stroke-width="0.6"/>
        <rect x="152" y="${y + 11}" width="${barW.toFixed(1)}" height="22" rx="6" fill="${col}"/>
        <text x="377" y="${y + 22}" fill="${col}" font-size="13" font-weight="800">${fmtWan(it.val)}</text>
        <text x="377" y="${y + 37}" fill="${softC}" font-size="10.5">(${pct.toFixed(1)}%)</text>`;
    }).join('');
    $('chartRevenue').innerHTML = `<svg viewBox="0 0 482 ${svgH}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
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
      $('cfFootnote').textContent = `第 10 年累計：買斷淨利 ${fmtWan(cf.buyCum[years], 1)}元｜客戶零出資分潤 ${fmtWan(cf.clientCum[years], 1)}元｜動態回本：${cf.pbDynamic ? cf.pbDynamic.toFixed(2) + ' 年' : '超過 10 年'}`;
    } else {
      g += `<line x1="${padL}" y1="9" x2="${padL + 16}" y2="9" stroke="#059669" stroke-width="2.6"/><text x="${padL + 20}" y="12" fill="${txtSoft}" font-size="10">客戶零出資累計分潤</text>`;
      $('cfFootnote').textContent = `10 年累計零出資分潤預估：${fmtWan(cf.clientCum[years], 1)}元（已計入電池年衰減 ${meta.degPct}%）。`;
    }
    g += `<polyline fill="none" stroke="#059669" stroke-width="2.4" ${isInt ? 'stroke-dasharray="5,3"' : ''} points="${cf.clientCum.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')}"/>`;
    $('chartCashflow').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderTariffRef() {
    const keys = ['EV_HV_2TIER', 'EV_LV_2TIER', 'HV_2TIER', 'HV_3TIER'];
    $('tariffRefBody').innerHTML = keys.map(k => {
      const t = state.tariffs.tariffs[k];
      if (!t) return '';
      const sPkStr = t.tiers === 3 ? `${t.pkS.toFixed(2)} / ${t.semiS.toFixed(2)}` : `${t.pkS.toFixed(t.category === 'ev' && k === 'EV_HV_2TIER' ? 4 : 2)}`;
      const sOffStr = k === 'EV_HV_2TIER' ? t.offS.toFixed(4) : t.offS.toFixed(2);
      const nsPkStr = k === 'EV_HV_2TIER' ? t.pkNS.toFixed(4) : t.pkNS.toFixed(2);
      const nsOffStr = k === 'EV_HV_2TIER' ? t.offNS.toFixed(4) : t.offNS.toFixed(2);
      const active = $('tariffType').value === k;
      return `<tr class="${active ? 'row-selected' : ''}">
        <td>${t.label}</td>
        <td>${sPkStr}</td>
        <td>${sOffStr}</td>
        <td>${nsPkStr}</td>
        <td>${nsOffStr}</td>
        <td>${t.basicS.toFixed(2)} / ${t.basicNS.toFixed(2)}</td>
      </tr>`;
    }).join('');
  }

  // =========================================================
  // Event Bindings
  // =========================================================
  function bindEvents() {
    $('presetSelect').addEventListener('change', e => {
      applyTemplate(e.target.value);
      toast(`已載入：${state.templates[e.target.value].label}`);
      scheduleCalc();
    });

    $('tariffType').addEventListener('change', () => {
      const k = $('tariffType').value;
      const t = state.tariffs.tariffs[k];
      // Default DLB ON for EV, OFF for general HV industrial
      if (t) $('hasDlb').checked = (t.category === 'ev');
      state.manualContractKw = null;
      syncTariffLabels();
      scheduleCalc();
    });

    document.querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => setCostMode(btn.dataset.costmode, true));
    });

    const liveIds = [
      'siteName', 'currentContractKw', 'summerMonth', 'summerPeakKwh', 'summerSemiKwh',
      'summerOffpeakKwh', 'summerMaxKw', 'nonsummerMonth', 'nonsummerPeakKwh',
      'nonsummerOffpeakKwh', 'nonsummerMaxKw', 'hasDlb', 'includeAncillary',
      'cabinetSelect', 'cfgUnitKw', 'cfgUnitKwh', 'cfgCostPerKwh', 'cfgBuildCostPerCabWan',
      'cfgEpcFixedWan', 'cfgOmWan', 'cfgDod', 'cfgRte', 'cfgCv', 'cfgDeg',
      'cfgAdrPerKw', 'cfgResPerKw', 'cfgShaveFactor', 'cfgMaxCab', 'cfgClientShare',
      'cfgAllowPenalty'
    ];
    liveIds.forEach(id => {
      const el = $(id);
      if (!el) return;
      el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
        if (id === 'cabinetSelect' || id === 'currentContractKw' || id === 'cfgAllowPenalty' || id === 'hasDlb') {
          state.manualContractKw = null;
        }
        scheduleCalc();
      });
    });

    $('sizingTableBody').addEventListener('click', e => {
      const tr = e.target.closest('tr[data-cab]');
      if (!tr) return;
      $('cabinetSelect').value = tr.dataset.cab;
      state.manualContractKw = null;
      scheduleCalc();
    });

    $('ccTableBody').addEventListener('click', e => {
      const tr = e.target.closest('tr[data-cc]');
      if (!tr) return;
      state.manualContractKw = Number(tr.dataset.cc);
      scheduleCalc();
    });

    $('btnResetCc').addEventListener('click', () => {
      state.manualContractKw = null;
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

    $('btnImportParams').addEventListener('click', () => $('fileImportParams').click());
    $('fileImportParams').addEventListener('change', importLocalParams);
    $('btnExportParams').addEventListener('click', exportLocalParams);
    $('btnResetParams').addEventListener('click', resetLocalParams);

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

  function importLocalParams(ev) {
    const f = ev.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const raw = JSON.parse(reader.result);
        const allowedNum = ['unitKw', 'unitKwh', 'costPerKwh', 'buildCostPerCabWan', 'epcFixed', 'omYr', 'dodPct', 'rtePct', 'cv', 'degPct', 'adrPerKw', 'resPerKw', 'clientShare', 'shaveFactor', 'maxCabinets'];
        const clean = {};
        allowedNum.forEach(k => {
          if (raw[k] !== undefined && Number.isFinite(Number(raw[k]))) clean[k] = Number(raw[k]);
        });
        if (raw.costMode === 'per_kwh' || raw.costMode === 'per_cab') clean.costMode = raw.costMode;
        if (raw.allowPenaltyOpt !== undefined) clean.allowPenaltyOpt = Boolean(raw.allowPenaltyOpt);
        if (Object.keys(clean).length === 0) return toast('檔案內未找到有效參數欄位');
        state.baseParams = { ...state.baseParams, ...clean };
        state.localParamsActive = true;
        fillParamInputs(state.baseParams);
        safeStorageSet(LOCAL_PARAMS_KEY, JSON.stringify(clean));
        syncModeClasses();
        scheduleCalc();
        toast('已匯入本機私有參數（僅存此瀏覽器）');
      } catch {
        toast('參數 JSON 解析失敗，請確認格式');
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
    try {
      state.baseParams = await fetchJson('./data/default-params.json');
    } catch {
      state.baseParams = window.ZerovaCalc.FALLBACK_PUBLIC.defaultParams;
    }
    fillParamInputs(state.baseParams);
    syncModeClasses();
    scheduleCalc();
    toast('已恢復公開預設參數');
  }

  async function copyClientShareLink() {
    const pubInput = collectPublicInput();
    const url = window.location.origin + window.location.pathname + '#case=' + encodeSharePayload(pubInput);
    try {
      await navigator.clipboard.writeText(url);
      toast('已複製客戶專屬連結（預設以簡報版開啟，不含內部成本）');
    } catch {
      window.prompt('請複製下方客戶專屬連結：', url);
    }
  }

  function exportJson() {
    const payload = {
      meta: { tool: 'ZEROVA_BESS_ROI_GHPAGES_V2', exportedAt: new Date().toISOString() },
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
        applyInputObject(data.site_input || data);
        scheduleCalc();
        toast('已匯入 JSON 案場參數');
      } catch {
        toast('JSON 解析失敗，請確認格式');
      }
    };
    reader.readAsText(f);
    ev.target.value = '';
  }

  bootstrap();
})();
