/**
 * ZEROVA BESS ROI Calculator — Frontend UI Controller (Static Edition v4.2)
 * ------------------------------------------------------------------------
 * 計算公式與 15 分鐘需量逐點 SOC 模擬皆已獨立於 assets/calc-engine.js；
 * index.html 僅含乾淨頁面結構與欄位 ID，不包含計算公式。
 * 支援「手動代表月份」與「匯入 15 分鐘 CSV」雙模式互斥切換，擇其一顯示。
 */

(function () {
  const state = {
    sourceMode: 'manual', // 'manual' | 'csv'
    parsedCsv: null,
    csvEncoding: '',
    costMode: 'per_kwh',
    tariffs: null,
    templates: null,
    baseParams: null,
    manualContractKw: null,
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

  async function loadConfigData(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function getRevenueLabels(includeAdr, includeReserve, omPct = 0) {
    const hasOm = omPct > 0.001;
    const omTag = hasOm ? `扣維運 ${omPct.toFixed(1)}%` : '';
    if (includeAdr && includeReserve) {
      return {
        kpi: hasOm ? '年度淨複合效益（扣維運）' : '年度複合總效益（四合一）',
        tableRow: hasOm ? `四合一淨複合效益（已${omTag}）` : '四合一複合總效益',
        escoRow: hasOm ? `四合一淨複合收益（已${omTag}）` : '四合一複合收益（含 ADR ＋ 即時備轉）'
      };
    }
    if (includeAdr) {
      return {
        kpi: hasOm ? '年度淨效益（含 ADR 扣維運）' : '年度總效益（含 ADR）',
        tableRow: hasOm ? `三合一淨效益（已${omTag}）` : '三合一總效益（TOU ＋ CC ＋ ADR）',
        escoRow: hasOm ? `三合一淨收益（已${omTag}）` : '三合一收益（TOU ＋ CC ＋ ADR）'
      };
    }
    if (includeReserve) {
      return {
        kpi: hasOm ? '年度淨效益（含備轉扣維運）' : '年度總效益（含即時備轉）',
        tableRow: hasOm ? `三合一淨效益（已${omTag}）` : '三合一總效益（TOU ＋ CC ＋ 即時備轉）',
        escoRow: hasOm ? `三合一淨收益（已${omTag}）` : '三合一收益（TOU ＋ CC ＋ 即時備轉）'
      };
    }
    return {
      kpi: hasOm ? '純表後淨效益（扣維運）' : '純表後年節費（TOU+CC）',
      tableRow: hasOm ? `純表後淨效益（已${omTag}）` : '純表後總效益（TOU ＋ CC）',
      escoRow: hasOm ? `純表後淨收益（已${omTag}）` : '純表後收益（TOU ＋ CC）'
    };
  }

  // =========================================================
  // Bootstrap
  // =========================================================
  async function bootstrap() {
    const fb = window.ZerovaCalc.FALLBACK_PUBLIC;
    try {
      state.tariffs = await loadConfigData('./data/tariffs.json');
      state.templates = await loadConfigData('./data/templates.json');
      state.baseParams = await loadConfigData('./data/default-params.json');
    } catch {
      state.tariffs = fb.tariffs;
      state.templates = fb.templates;
      state.baseParams = fb.defaultParams;
      toast('已改用內建預設電價與參數資料');
    }

    $('appBrandTitle').textContent = state.baseParams.toolTitle || '儲能投資效益與 ROI 評估工具';
    $('appBrandSubtitle').textContent = state.baseParams.toolSubtitle || '通用版表後儲能 ROI 試算｜支援代表月份與 15 分鐘需量表分析';

    fillParamInputs(state.baseParams);
    applyTemplate('ev_fleet_demo');
    syncTariffLabels();
    setSourceMode('manual', false);
    bindEvents();
    triggerCalc();
  }

  // =========================================================
  // Source Mode Switch (Mutually Exclusive Display)
  // =========================================================
  function setSourceMode(mode, recalc = true) {
    state.sourceMode = mode === 'csv' ? 'csv' : 'manual';
    const isCsv = state.sourceMode === 'csv';

    $('tabSrcManual').classList.toggle('active', !isCsv);
    $('tabSrcManual').setAttribute('aria-selected', String(!isCsv));
    $('tabSrcCsv').classList.toggle('active', isCsv);
    $('tabSrcCsv').setAttribute('aria-selected', String(isCsv));

    // Left input sections (strictly one visible)
    $('manualInputSection').classList.toggle('hidden', isCsv);
    $('csvInputSection').classList.toggle('hidden', !isCsv);

    // Topbar preset selector only applies to manual mode
    $('presetSelect').classList.toggle('hidden', isCsv);
    $('presetDivider').classList.toggle('hidden', isCsv);

    // Mode badge
    const badge = $('inputModeBadge');
    if (isCsv) {
      badge.textContent = state.parsedCsv ? '15 分鐘實測模擬' : '待匯入 CSV';
      badge.className = state.parsedCsv ? 'badge badge-green' : 'badge badge-warn';
    } else {
      badge.textContent = '代表月份初估';
      badge.className = 'badge badge-blue';
    }

    // Right dashboard sections (strictly one visible)
    if (isCsv && !state.parsedCsv) {
      $('csvEmptyBanner').classList.remove('hidden');
      $('dashboardResults').classList.add('hidden');
    } else {
      $('csvEmptyBanner').classList.add('hidden');
      $('dashboardResults').classList.remove('hidden');
      $('manualOnlySection').classList.toggle('hidden', isCsv);
      $('csvOnlySection').classList.toggle('hidden', !isCsv);
    }

    if (recalc) {
      state.manualContractKw = null;
      scheduleCalc();
    }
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
    $('cfgOmPct').value = cfg.omPct ?? 3;
    $('cfgDod').value = cfg.dodPct ?? 100;
    $('cfgRte').value = cfg.rtePct ?? 91;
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
      omPct: numVal('cfgOmPct', 3),
      dodPct: numVal('cfgDod', 100),
      rtePct: numVal('cfgRte', 91),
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
  function collectInput() {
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
      includeAdr: $('includeAdr').checked,
      includeReserve: $('includeReserve').checked,
      excludeOverlapStart: $('excludeOverlapStart').checked,
      cabinetSelect: $('cabinetSelect').value || 'auto',
      manualContractKw: state.manualContractKw,
      overrideConfig: readAllCfgInputs()
    };
  }

  function applyTemplate(key) {
    const t = state.templates[key];
    if (!t) return;
    $('presetSelect').value = key;
    state.manualContractKw = null;
    $('siteName').value = t.siteName ?? '';
    $('tariffType').value = state.tariffs.tariffs[t.tariffType] ? t.tariffType : 'EV_HV_2TIER';
    $('currentContractKw').value = t.currentContractKw ?? 1000;
    $('summerMonth').value = t.summerMonth ?? 7;
    $('summerPeakKwh').value = t.summerPeakKwh ?? 0;
    $('summerSemiKwh').value = t.summerSemiKwh ?? 0;
    $('summerOffpeakKwh').value = t.summerOffpeakKwh ?? 0;
    $('summerMaxKw').value = t.summerMaxKw ?? 0;
    $('nonsummerMonth').value = t.nonsummerMonth ?? 10;
    $('nonsummerPeakKwh').value = t.nonsummerPeakKwh ?? 0;
    $('nonsummerOffpeakKwh').value = t.nonsummerOffpeakKwh ?? 0;
    $('nonsummerMaxKw').value = t.nonsummerMaxKw ?? 0;
    $('hasDlb').checked = t.hasDlb !== undefined ? Boolean(t.hasDlb) : true;
    $('includeAdr').checked = t.includeAdr !== undefined ? Boolean(t.includeAdr) : true;
    $('includeReserve').checked = t.includeReserve !== undefined ? Boolean(t.includeReserve) : true;
    $('cabinetSelect').value = 'auto';
    syncTariffLabels();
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

  function syncContractSlider(meta, selCc) {
    const slider = $('targetContractRange');
    const minCc = meta.ccMin ?? 100;
    const maxCc = meta.ccStart ?? 800;
    const step = meta.ccStep ?? 50;

    slider.min = String(minCc);
    slider.max = String(maxCc);
    slider.step = String(step);
    slider.disabled = (maxCc <= minCc);
    slider.value = String(selCc);

    $('targetContractLabel').textContent = `${fmtNum(selCc)} kW`;
    $('targetContractMinLbl').textContent = `${fmtNum(minCc)} kW`;
    $('targetContractMaxLbl').textContent = `${fmtNum(maxCc)} kW`;

    const modeBadge = $('targetContractModeBadge');
    if (meta.isManualCc) {
      modeBadge.textContent = '手動調整';
      modeBadge.className = 'badge badge-blue';
    } else {
      modeBadge.textContent = '自動最佳';
      modeBadge.className = 'badge badge-green';
    }
    $('btnResetCcLeft').classList.toggle('hidden', !meta.isManualCc);
  }

  // =========================================================
  // CSV Upload & Parsing
  // =========================================================
  function setCalcStatus(msg, isErr = false) {
    const el = $('calcStatusMsg');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isErr ? 'var(--danger)' : 'var(--accent)';
    el.style.fontWeight = isErr ? '700' : '600';
  }

  function handleCsvFile(file) {
    if (!file) return;
    $('csvErrorAlert').innerHTML = '';
    setCalcStatus('CSV 解析與模擬中…');
    const prevCsv = state.parsedCsv;
    const prevEnc = state.csvEncoding;
    const prevManualCc = state.manualContractKw;
    const prevCab = $('cabinetSelect').value;
    const prevContractKw = $('currentContractKw').value;
    const prevTariff = $('tariffType').value;
    const prevDlb = $('hasDlb').checked;
    const prevSiteName = $('siteName').value;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const { text, encoding } = window.ZerovaCalc.decodeCsvBuffer(reader.result);
        const parsed = window.ZerovaCalc.parseDemandCsv(text, file.name);
        state.parsedCsv = parsed;
        state.csvEncoding = encoding;
        state.manualContractKw = null;
        $('cabinetSelect').value = 'auto';

        // Auto-populate current contract capacity from CSV if available
        if (parsed.contractFromCsv > 0) {
          $('currentContractKw').value = parsed.contractFromCsv;
        }
        // Auto-switch tariff hint only if semi-peak data exists and user still on EV tariff
        if (parsed.hasSemiData && $('tariffType').value === 'EV_HV_2TIER') {
          $('tariffType').value = 'HV_3TIER';
          $('hasDlb').checked = false;
          syncTariffLabels();
        }
        // Use filename when siteName is blank or still the default demo placeholder
        if (!$('siteName').value.trim() || $('siteName').value.startsWith('示範')) {
          $('siteName').value = file.name.replace(/\.csv$/i, '');
        }

        // Run calculation FIRST; only reveal CSV dashboard if calculation fully succeeds
        const input = collectInput();
        const ok = runCsvCalcAndRender(parsed, input);
        if (!ok) {
          throw new Error('CSV 逐點模擬或畫面渲染失敗，請檢視上方錯誤提示。');
        }
        renderCsvMetaBox(parsed, encoding);
        setSourceMode('csv', false);
        toast(`已成功匯入並完成模擬：${fmtNum(parsed.rowCount)} 筆（${encoding}）`);
      } catch (err) {
        console.error('[CSV Import/Calc Error]', err);
        state.parsedCsv = prevCsv;
        state.csvEncoding = prevEnc;
        state.manualContractKw = prevManualCc;
        $('cabinetSelect').value = prevCab;
        $('currentContractKw').value = prevContractKw;
        $('tariffType').value = prevTariff;
        $('hasDlb').checked = prevDlb;
        $('siteName').value = prevSiteName;
        syncTariffLabels();
        if (!prevCsv) {
          $('csvMetaBox').classList.add('hidden');
        } else {
          renderCsvMetaBox(prevCsv, prevEnc);
        }
        $('csvErrorAlert').innerHTML = `<div class="callout callout-red"><div>${escapeHtml(err.message || 'CSV 解析或模擬失敗，請檢查檔案格式。')}</div></div>`;
        setCalcStatus(`計算失敗：${err.message || err}`, true);
        toast('CSV 匯入或模擬失敗');
      }
    };
    reader.onerror = () => {
      $('csvErrorAlert').innerHTML = '<div class="callout callout-red"><div>讀取檔案時發生錯誤，請重新選取。</div></div>';
    };
    reader.readAsArrayBuffer(file);
  }

  function renderCsvMetaBox(csv, encoding) {
    $('csvMetaBox').classList.remove('hidden');
    $('csvFileName').textContent = csv.fileName;
    $('csvMetaGrid').innerHTML = `
      <span>資料期間：<b>${escapeHtml(csv.minDate)}–${escapeHtml(csv.maxDate)}</b></span>
      <span>有效筆數：<b>${fmtNum(csv.rowCount)} 筆（${csv.totalDays} 天）</b></span>
      <span>工作日數：<b>${csv.totalWorkdays} 日（夏 ${csv.summerWorkdays} / 非夏 ${csv.nsWorkdays}）</b></span>
      <span>原契約 / 編碼：<b>${csv.contractFromCsv > 0 ? fmtNum(csv.contractFromCsv) + ' kW' : '未提供'} / ${encoding}</b></span>
      <span>原始最高：<b>${fmtNum(Math.round(csv.maxLoad))} kW</b></span>
      <span>平均 / 最低：<b>${fmtNum(csv.meanLoad, 1)} / ${fmtNum(Math.round(csv.minLoad))} kW</b></span>
    `;
    const notes = [];
    if (csv.overlapCount > 0) {
      notes.push(`偵測到 <b>${fmtNum(csv.overlapCount)}</b> 筆尖離峰邊界重疊刻，預設排除起始刻（24 刻＝6 小時）。`);
    }
    if (csv.solarNonZeroCount > 0) {
      notes.push(`含太陽光電欄位（最大 ${fmtNum(Math.round(csv.solarMaxKw))} kW，合計 ${fmtNum(Math.round(csv.solarTotalKwh))} kWh）。`);
    } else {
      notes.push('太陽光電欄位目前無發電紀錄（未併入此電表或全空）。');
    }
    if (csv.totalDays < 350) {
      notes.push(`<span class="text-warn">注意：資料未滿 365 天（目前 ${csv.totalDays} 天），電費與罰款依實測期間直接統計。</span>`);
    }
    $('csvMetaNote').innerHTML = notes.join('<br />');
  }

  function clearCsv() {
    state.parsedCsv = null;
    state.csvEncoding = '';
    state.manualContractKw = null;
    $('csvFileInput').value = '';
    $('csvMetaBox').classList.add('hidden');
    $('csvErrorAlert').innerHTML = '';
    setSourceMode('csv', false);
    toast('已清除 CSV 檔案');
  }

  // =========================================================
  // Calculation Trigger
  // =========================================================
  function runCsvCalcAndRender(parsedCsv, input) {
    const seq = ++state.calcSeq;
    const result = window.ZerovaCalc.calculateFromCsv(parsedCsv, input, state.baseParams, state.tariffs);
    if (seq !== state.calcSeq) return false;
    state.lastResult = result;
    $('csvEmptyBanner').classList.add('hidden');
    $('dashboardResults').classList.remove('hidden');
    $('manualOnlySection').classList.add('hidden');
    $('csvOnlySection').classList.remove('hidden');
    renderDashboard(result, input);
    const now = new Date().toLocaleTimeString('zh-TW', { hour12: false });
    setCalcStatus(`已重新計算（${now}・CSV 實測）`);
    return true;
  }

  function scheduleCalc() {
    setCalcStatus('計算更新中…');
    clearTimeout(state.calcTimer);
    state.calcTimer = setTimeout(() => triggerCalc(), state.sourceMode === 'csv' ? 80 : 16);
  }

  function triggerCalc() {
    const seq = ++state.calcSeq;
    try {
      const input = collectInput();
      $('clientShareLabel').textContent = $('cfgClientShare').value + '%';

      if (state.sourceMode === 'csv') {
        if (!state.parsedCsv) {
          $('csvEmptyBanner').classList.remove('hidden');
          $('dashboardResults').classList.add('hidden');
          setCalcStatus('等待匯入 CSV 檔案');
          return;
        }
        runCsvCalcAndRender(state.parsedCsv, input);
      } else {
        const result = window.ZerovaCalc.calculate(input, state.baseParams, state.tariffs);
        if (seq !== state.calcSeq) return;
        state.lastResult = result;
        $('csvEmptyBanner').classList.add('hidden');
        $('dashboardResults').classList.remove('hidden');
        $('manualOnlySection').classList.remove('hidden');
        $('csvOnlySection').classList.add('hidden');
        renderDashboard(result, input);
        const now = new Date().toLocaleTimeString('zh-TW', { hour12: false });
        setCalcStatus(`已重新計算（${now}）`);
      }
    } catch (err) {
      console.error('[ROI Calc Error]', err);
      setCalcStatus(`計算失敗：${err.message || err}`, true);
      toast('重新計算發生錯誤，請檢視左側紅字提示');
    }
  }

  // =========================================================
  // Render Dashboard (Shared + Mode-Specific)
  // =========================================================
  function renderDashboard(res, userInput) {
    const { meta, config: cfg, tariff, demand, bestCabinetN, bestCombo, selected: sel, cabinetRows, ccSweep, cashflow } = res;
    const isCsv = res.sourceMode === 'csv';
    const sharePct = Math.round(meta.clientShare * 100);
    const siteLabel = userInput.siteName || '未命名評估案場';
    const toolTitle = state.baseParams.toolTitle || '儲能投資效益與 ROI 評估工具';
    const epcWan = cfg.epcFixed / 10000;
    const revLbls = getRevenueLabels(demand.includeAdr, demand.includeReserve, cfg.omPct);

    populateCabinetSelect(meta);
    syncContractSlider(meta, sel.cc);

    // Formula preview line
    const omPreview = cfg.omPct > 0 ? `｜年維運保險 ${cfg.omPct.toFixed(1)}%（依總建置成本）` : '';
    if (meta.costMode === 'per_kwh') {
      const cabWan = (meta.unitKwh * cfg.costPerKwh) / 10000;
      $('capexFormulaPreview').textContent = `單櫃設備 ${cabWan.toFixed(1)} 萬（${meta.unitKwh} 度 × ${fmtNum(cfg.costPerKwh)} 元）${epcWan > 0 ? ` ＋ 固定機電 ${fmtNum(epcWan)} 萬` : ''}${omPreview}`;
    } else {
      $('capexFormulaPreview').textContent = `總建置成本 = 櫃數 × ${fmtNum(cfg.buildCostPerCabWan, 1)} 萬/櫃${epcWan > 0 ? ` ＋ 固定機電 ${fmtNum(epcWan)} 萬` : ''}${omPreview}`;
    }

    // Print & page title
    document.title = `${siteLabel}｜${toolTitle}`;
    $('printSiteTitle').textContent = `${siteLabel}｜儲能投資效益評估報告`;
    $('printDate').textContent = `產出日期：${new Date().toLocaleDateString('zh-TW')}`;
    $('printMetaLine').textContent = `馳諾瓦科技 Zerova Technologies｜${tariff.label}｜${isCsv ? '15 分鐘需量實測模擬' : '代表月份初估'}`;

    // Status Banner
    $('resSiteName').textContent = siteLabel;
    $('resTariffBadge').textContent = tariff.label;
    $('resBestComboBadge').textContent = `最佳組合：${bestCombo.n} 櫃 + 契約 ${fmtNum(bestCombo.cc)} kW`;
    $('resSourceBadge').textContent = isCsv ? `實測 CSV（${fmtNum(res.csvInfo.rowCount)} 筆）` : `代表月份（夏 ${demand.sM} / 非夏 ${demand.nsM} 月）`;
    $('resSourceBadge').className = isCsv ? 'badge badge-green' : 'badge badge-blue';
    $('resPenaltyWarnBadge').classList.toggle('hidden', sel.penaltyYr <= 0.01);

    if (isCsv) {
      const ci = res.csvInfo;
      $('resBasisSummary').textContent =
        `期間 ${ci.minDate}–${ci.maxDate}（${ci.totalDays} 天）｜總用電 ${(demand.totKwh / 10000).toFixed(1)} 萬度｜尖峰佔比 ${demand.peakPct.toFixed(1)}%｜日尖峰 CV=${ci.pkCv.toFixed(2)}｜基準電費 ${fmtWan(demand.baseTotal)}`;
    } else {
      $('twoMonthAlerts').innerHTML = demand.alerts.map(a => {
        const cls = a.type === 'danger' ? 'callout-red' : 'callout-warn';
        return `<div class="callout ${cls}"><div>${escapeHtml(a.text)}</div></div>`;
      }).join('');
      $('resBasisSummary').textContent =
        `代表月：夏 ${demand.sM} 月 / 非夏 ${demand.nsM} 月｜年化用電 ${(demand.totKwh / 10000).toFixed(1)} 萬度｜尖峰${tariff.tiers === 3 ? '含半尖峰' : ''}佔比 ${demand.peakPct.toFixed(1)}%｜基準年電費 ${fmtWan(demand.baseTotal)}`;
    }

    // KPI Cards
    const isAutoCab = ($('cabinetSelect').value || 'auto') === 'auto';
    $('kpiConfig').textContent = `${sel.n} 櫃${isAutoCab && sel.n === bestCabinetN ? ' ★' : ''}`;
    $('kpiConfigSub').textContent = `${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh（移轉 ${sel.transferPct.toFixed(1)}%）`;

    $('kpiCcLabel').textContent = meta.isManualCc ? '目標契約容量（手動調整）' : '推薦契約容量（800kW 起算）';
    $('kpiCc').textContent = `${fmtNum(sel.cc)} kW`;
    let ccSubText = `由 ${fmtNum(demand.currentCc)} kW 調降｜預估零超約`;
    if (sel.dlbSuppressed) {
      ccSubText = `由 ${fmtNum(demand.currentCc)} kW 調降｜DLB 免罰（原 ${sel.rawOverCount} 筆）`;
    } else if (sel.penaltyYr > 0.01) {
      ccSubText = isCsv
        ? `由 ${fmtNum(demand.currentCc)} kW 調降｜超約 ${sel.overCount} 筆（max ${fmtNum(Math.round(sel.maxPoiKw))} kW）`
        : `由 ${fmtNum(demand.currentCc)} kW 調降｜預估超約 ${fmtNum(Math.round(sel.maxOverKw))} kW`;
    }
    $('kpiCcSub').textContent = ccSubText;

    $('kpiRevLabel').textContent = revLbls.kpi;
    $('kpiRev').textContent = fmtWan(sel.totalRev);
    const billCutPct = demand.baseTotal > 0 ? ((sel.touSav + sel.ccNetSav + sel.adr) / demand.baseTotal) * 100 : 0;
    let revSub = `台電電費單減少約 ${billCutPct.toFixed(1)}%（純表後）`;
    if (sel.omYr > 0.01) {
      revSub = `毛效益 ${fmtWan(sel.grossRev)} － 維運 ${fmtWan(sel.omYr)}（電費降 ${billCutPct.toFixed(1)}%）`;
    } else if (demand.includeAdr && demand.includeReserve) {
      revSub = `台電電費單減少約 ${billCutPct.toFixed(1)}% ＋ 聚合交易`;
    } else if (demand.includeAdr) {
      revSub = `台電電費單減少約 ${billCutPct.toFixed(1)}%（含 ADR 扣減）`;
    } else if (demand.includeReserve) {
      revSub = `電費單減少約 ${billCutPct.toFixed(1)}% ＋ 即時備轉`;
    }
    $('kpiRevSub').textContent = revSub;

    $('kpiRoi').textContent = Number.isFinite(sel.roiPct) ? `${sel.roiPct.toFixed(1)}%` : '—';
    $('kpiRoiSub').textContent = `回收期 ${sel.paybackYr ? sel.paybackYr.toFixed(2) + ' 年' : '—'}｜CAPEX ${fmtWan(sel.capex, 0)}`;

    // Bloated existing contract callout
    const bloatBox = $('bloatedCcAlert');
    if (demand.isBloatedContract && demand.passiveCcSav > 10000) {
      bloatBox.innerHTML = `<div class="callout callout-blue" style="margin-top:0;margin-bottom:16px;"><div><strong>契約結構提醒：</strong>現行契約 ${fmtNum(demand.currentCc)} kW 明顯高於場站最高需量 ${fmtNum(Math.round(demand.maxKw))} kW；建議降載節費中，約 <strong>${fmtWan(demand.passiveCcSav)}/年</strong> 係來自調整既有過高契約至 800 kW（或原峰值級距），其餘為儲能削峰效益。</div></div>`;
    } else if (meta.belowHvWarning) {
      bloatBox.innerHTML = `<div class="callout callout-warn" style="margin-top:0;margin-bottom:16px;"><div><strong>高壓門檻提醒：</strong>目前輸入現行契約 ${fmtNum(demand.currentCc)} kW 低於台電高壓供電常見下限 100 kW，已直接以現行契約評估。</div></div>`;
    } else {
      bloatBox.innerHTML = '';
    }

    // CC Optimization badge & reset button
    $('ccOptBadge').textContent = meta.isManualCc
      ? `手動鎖定 ${fmtNum(sel.cc)} kW`
      : `最佳契約 ${fmtNum(demand.optimalCcForSelN)} kW`;
    $('btnResetCc').classList.toggle('hidden', !meta.isManualCc);
    $('ccSweepNote').textContent = isCsv
      ? `15 分鐘逐點模擬（${sel.n} 櫃 ${fmtNum(sel.pNom)} kW）：削峰後最高 POI ${fmtNum(Math.round(sel.maxPoiKw))} kW（夏 ${fmtNum(Math.round(sel.sShaved))} / 非夏 ${fmtNum(Math.round(sel.nsShaved))} kW）${sel.dlbSuppressed ? `；DLB 安全下限約 ${fmtNum(Math.round(sel.dlbMinCc))} kW。` : `；最低離峰補電約 ${fmtNum(Math.round(sel.chgFloor))} kW。`}`
      : `代表月份推估（${sel.n} 櫃 ${fmtNum(sel.pNom)} kW）：預估削峰後夏月 ${fmtNum(Math.round(sel.sShaved))} kW / 非夏月 ${fmtNum(Math.round(sel.nsShaved))} kW（最低離峰補電需求約 ${fmtNum(Math.round(sel.chgFloor))} kW）。`;

    // Sizing Table
    $('sizingSub').textContent = `每組櫃數均已自 ${fmtNum(meta.ccStart)} kW 往下掃描至 ${fmtNum(meta.ccMin)} kW，選出最佳契約容量（點擊列切換）`;
    $('sizingTableBody').innerHTML = cabinetRows.map(r => {
      const isBest = r.n === bestCabinetN;
      const isSel = r.n === sel.n;
      let tag = '評估中';
      if (isBest) tag = '<span class="badge badge-green">★ 最佳 ROI</span>';
      else if (r.transferPct > 97) tag = '<span class="badge badge-warn">邊際遞減</span>';
      else if (r.dlbSuppressed) tag = '<span class="badge badge-blue">DLB 零超約</span>';
      else if (r.penaltyYr > 0.01) tag = '<span class="badge badge-warn">仍有超約</span>';
      return `<tr class="row-clickable ${isSel ? 'row-selected' : (isBest ? 'row-highlight' : '')}" data-cab="${r.n}">
        <td>${r.n} 櫃（${fmtNum(r.pNom)} kW / ${fmtNum(r.eNom)} kWh）</td>
        <td><strong>${fmtNum(r.cc)} kW</strong></td>
        <td>${r.transferPct.toFixed(1)}%</td>
        <td>${fmtWan(r.touSav)}</td>
        <td>${fmtWan(r.ccNetSav)}</td>
        <td>${fmtWan(r.capex, 0)}</td>
        <td><strong>${fmtWan(r.totalRev)}</strong></td>
        <td>${r.roiPct.toFixed(1)}%</td>
        <td>${r.paybackYr ? r.paybackYr.toFixed(2) + ' 年' : '—'}</td>
        <td>${tag}</td>
      </tr>`;
    }).join('');

    // CC Sweep Table
    $('ccTableMeta').textContent = `目前檢視：${sel.n} 櫃（${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh），點擊列或拖曳左側滑桿即可調整契約`;
    $('ccTableBody').innerHTML = ccSweep.map(o => {
      const isOpt = o.cc === demand.optimalCcForSelN;
      const isSel = o.cc === sel.cc;
      const penFlag = o.penaltyYr > 0.01;
      let penCell = '$0';
      if (o.dlbSuppressed) penCell = `<span class="text-blue">DLB 免罰 (原 ${fmtWan(o.penaltyRawYr)})</span>`;
      else if (penFlag) penCell = `<span class="text-red">-${fmtWan(o.penaltyYr)}</span>`;

      let status = o.dlbSuppressed ? '<span class="badge badge-blue">DLB 零超約</span>' : '<span class="badge badge-blue">零超約</span>';
      if (isOpt && !penFlag) status = '<span class="badge badge-green">★ 最佳契約</span>';
      else if (isOpt && penFlag) status = '<span class="badge badge-warn">★ 最佳(含超約)</span>';
      else if (penFlag) status = `<span class="badge badge-red">超約 ${fmtNum(Math.round(o.maxOverKw))}kW</span>`;

      return `<tr class="row-clickable ${isSel ? 'row-selected' : (isOpt ? 'row-highlight' : '')}" data-cc="${o.cc}">
        <td>${fmtNum(o.cc)} kW</td>
        <td>夏 ${fmtNum(Math.round(o.sShaved))} / 非夏 ${fmtNum(Math.round(o.nsShaved))}</td>
        <td>${fmtWan(o.ccGrossSav)}</td>
        <td>${penCell}</td>
        <td><strong>${fmtWan(o.ccNetSav)}</strong></td>
        <td>${fmtWan(o.totalRev)}</td>
        <td>${o.roiPct.toFixed(1)}%</td>
        <td>${status}</td>
      </tr>`;
    }).join('');

    // Bill Before / After Table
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
      ${sel.dlbSuppressed ? `<tr>
        <td>超約附加費（已由 DLB 抑制）</td>
        <td>$0</td>
        <td class="text-blue">$0（純儲能原 ${fmtNtd(sel.penaltyRawYr)}）</td>
        <td class="text-blue">DLB 免罰</td>
      </tr>` : ''}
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
      ${demand.includeAdr ? `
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
      </tr>` : ''}
      ${demand.includeReserve ? `
      <tr>
        <td>表後即時備轉（聚合交易收益）</td>
        <td>$0</td>
        <td>-${fmtNtd(sel.reserve)}</td>
        <td class="text-green"><strong>+${fmtNtd(sel.reserve)}</strong></td>
      </tr>` : ''}
      ${sel.omYr > 0.01 ? `
      <tr>
        <td>年維運保險費（${fmtWan(sel.capex, 0)} × ${sel.omPct.toFixed(1)}%）</td>
        <td>—</td>
        <td class="text-red">${fmtNtd(sel.omYr)}</td>
        <td class="text-red">-${fmtNtd(sel.omYr)}</td>
      </tr>` : ''}
      ${(demand.includeAdr || demand.includeReserve || sel.omYr > 0.01) ? `
      <tr class="row-highlight">
        <td>${revLbls.tableRow}</td>
        <td>—</td>
        <td>電費單降幅約 ${billCutPct.toFixed(1)}%</td>
        <td class="${sel.totalRev >= 0 ? 'text-green' : 'text-red'}"><strong>${sel.totalRev >= 0 ? '+' : ''}${fmtNtd(sel.totalRev)} / 年</strong></td>
      </tr>` : ''}
    `;

    // ESCO Table
    const clientCutPct = demand.baseTotal > 0 ? (sel.clientShare / demand.baseTotal) * 100 : 0;
    $('escoTableBody').innerHTML = `
      <tr>
        <td>建置總投資 CAPEX</td>
        <td><strong>${fmtWan(sel.capex, 1)}元</strong></td>
        <td>設備 ${fmtWan(sel.equipCost, 0)}${sel.epcFixed > 0 ? ` ＋ 固定機電 ${fmtWan(sel.epcFixed, 0)}` : ''}</td>
        <td>—</td>
      </tr>
      ${sel.omYr > 0.01 ? `
      <tr>
        <td>年維運保險費（總建置成本 × ${sel.omPct.toFixed(1)}%）</td>
        <td class="text-red">-${fmtWan(sel.omYr, 2)} / 年</td>
        <td class="text-red">-${sel.omPct.toFixed(1)}%</td>
        <td>—</td>
      </tr>` : ''}
      <tr>
        <td>純表後${sel.omYr > 0.01 ? '淨' : ''}收益（TOU ＋ 淨 CC${sel.omYr > 0.01 ? ' － 維運' : ''}）</td>
        <td>${fmtWan(sel.pureNetBtm)} / 年</td>
        <td>${sel.pureRoiPct.toFixed(1)}%</td>
        <td>${sel.purePaybackYr ? sel.purePaybackYr.toFixed(2) + ' 年' : '—'}</td>
      </tr>
      <tr class="row-highlight">
        <td>${revLbls.escoRow}</td>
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

    // Mode-specific sections
    if (!isCsv && res.sensitivity) {
      $('sensitivityGrid').innerHTML = [
        { lbl: '保守（尖峰 −15%）', row: res.sensitivity.low, cls: '', valCls: '' },
        { lbl: '基準（目前輸入）', row: res.sensitivity.base, cls: 'base', valCls: 'text-blue' },
        { lbl: '樂觀（尖峰 +15%）', row: res.sensitivity.high, cls: '', valCls: 'text-green' }
      ].map(c => `<div class="sens-card ${c.cls}">
        <div class="s-lbl">${c.lbl}</div>
        <div class="s-val ${c.valCls}">${fmtWan(c.row.totalRev)}</div>
        <div class="s-sub">ROI ${c.row.roiPct.toFixed(1)}%｜移轉 ${c.row.transferPct.toFixed(0)}%</div>
      </div>`).join('');
    }

    if (isCsv && res.csvDetails) {
      renderCsvOnlySections(res.csvInfo, res.csvDetails, sel);
    }

    renderCcSweepChart(ccSweep, demand.optimalCcForSelN, sel.cc);
    renderSizingChart(cabinetRows, bestCabinetN, sel.n);
    renderRevenueChart(sel, demand.includeAdr, demand.includeReserve, meta);
    renderCashflowChart(cashflow, meta);
    renderTariffRef();
  }

  function renderCsvOnlySections(ci, details, sel) {
    // 1. Summer & Non-summer 24h weekday profiles
    renderProfileChart('chartSummerProfile', details.summerProfile, sel.cc, 16, 22);
    renderProfileChart('chartNonsummerProfile', details.nonsummerProfile, sel.cc, 15, 21);

    $('summerProfileNote').textContent = details.summerProfile.dayCount > 0
      ? `取自 ${details.summerProfile.dayCount} 個夏月平日｜尖峰時段日均峰值由 ${fmtNum(Math.round(details.summerProfile.winOrigMax))} kW 降至 ${fmtNum(Math.round(details.summerProfile.winPoiMax))} kW`
      : '此 CSV 無夏月工作日資料';
    $('nonsummerProfileNote').textContent = details.nonsummerProfile.dayCount > 0
      ? `取自 ${details.nonsummerProfile.dayCount} 個非夏月平日｜尖峰時段日均峰值由 ${fmtNum(Math.round(details.nonsummerProfile.winOrigMax))} kW 降至 ${fmtNum(Math.round(details.nonsummerProfile.winPoiMax))} kW`
      : '此 CSV 無非夏月工作日資料';

    // 2. 12-Month Table
    $('monthlyStatsMeta').textContent = `目標契約 ${fmtNum(sel.cc)} kW｜尖峰日均 ${fmtNum(Math.round(ci.pkMean))} kWh（標準差 ${fmtNum(Math.round(ci.pkStd))}、CV ${ci.pkCv.toFixed(2)}）`;
    $('csvMonthlyTableBody').innerHTML = details.monthlyStats.map(m => {
      const hasPen = m.penalty > 0.5;
      const pkSum = m.peakKwh + m.semiKwh;
      return `<tr>
        <td>${m.m} 月</td>
        <td>${m.days} / ${m.workdays}</td>
        <td>${fmtNum(m.totalKwh, 1)}</td>
        <td>${fmtNum(pkSum, 1)}</td>
        <td>${fmtNum(m.offKwh, 1)}</td>
        <td>${m.peakPct.toFixed(1)}%</td>
        <td>${fmtNum(Math.round(m.rawMaxKw))} kW</td>
        <td class="${hasPen && !sel.dlbSuppressed ? 'text-red' : ''}"><strong>${fmtNum(Math.round(m.poiMaxKw))} kW</strong></td>
        <td class="${hasPen && !sel.dlbSuppressed ? 'text-red' : 'text-blue'}">${hasPen ? (sel.dlbSuppressed ? 'DLB 免罰' : '-' + fmtNtd(m.penalty)) : '$0'}</td>
      </tr>`;
    }).join('');

    // 3. Over-contract / Top POI events
    if (details.isOverEvents) {
      $('csvEventsTitle').textContent = sel.dlbSuppressed
        ? `純儲能超約 ${fmtNum(sel.cc)} kW 紀錄（啟用 DLB 可免除）`
        : `削峰後超約 ${fmtNum(sel.cc)} kW 明細（前 ${details.events.length} 筆）`;
      $('csvEventsBadge').textContent = `共 ${sel.rawOverCount} 筆 / ${fmtNum(ci.rowCount)} 筆`;
      $('csvEventsBadge').className = sel.dlbSuppressed ? 'badge badge-blue' : 'badge badge-red';
    } else {
      $('csvEventsTitle').textContent = `削峰後前 ${details.events.length} 高 POI 需量明細（零超約）`;
      $('csvEventsBadge').textContent = `0 筆超約 / ${fmtNum(ci.rowCount)} 筆`;
      $('csvEventsBadge').className = 'badge badge-green';
    }

    $('csvEventsTableBody').innerHTML = details.events.map(ev => {
      const ov = ev.overKw > 0.5;
      return `<tr class="${ov && !sel.dlbSuppressed ? 'row-selected' : ''}">
        <td>${escapeHtml(ev.date)}</td>
        <td>${escapeHtml(ev.time)}</td>
        <td>${escapeHtml(ev.tierLabel)}</td>
        <td>${fmtNum(Math.round(ev.rawKw))}</td>
        <td class="${ev.bessKw < 0 ? 'text-red' : (ev.bessKw > 0 ? 'text-blue' : '')}">${ev.bessKw > 0 ? '+' : ''}${fmtNum(Math.round(ev.bessKw))}</td>
        <td><strong>${fmtNum(Math.round(ev.poiKw))}</strong></td>
        <td class="${ov ? (sel.dlbSuppressed ? 'text-blue' : 'text-red') : 'text-green'}">${ov ? '+' + fmtNum(Math.round(ev.overKw)) + ' kW' : '未超約'}</td>
        <td>${ev.socPct.toFixed(1)}%</td>
      </tr>`;
    }).join('');

    const rawTopText = details.rawTopEvents.slice(0, 3).map(e => `${e.date} ${e.time} (${fmtNum(Math.round(e.kw))} kW・${e.tierLabel})`).join('、');
    $('csvEventsNote').innerHTML = `原始未裝儲能前 3 高需量：${escapeHtml(rawTopText)}。`;
  }

  // =========================================================
  // Inline SVG Charts
  // =========================================================
  function renderProfileChart(elId, profile, targetCc, pkStart, pkEnd) {
    if (!profile || profile.dayCount === 0) {
      $(elId).innerHTML = '<div class="card-sub" style="padding:36px 0;text-align:center;">此季節無平日資料可供繪圖</div>';
      return;
    }
    const W = 450, H = 210, padL = 42, padR = 14, padT = 14, padB = 26;
    const cw = W - padL - padR, ch = H - padT - padB;
    const txtSoft = cssVar('--text-soft'), borderC = cssVar('--border');

    let yMin = -100, yMax = Math.max(targetCc, 300);
    profile.hours.forEach(p => {
      yMax = Math.max(yMax, p.origKw, p.poiKw, p.bessKw);
      yMin = Math.min(yMin, p.bessKw);
    });
    yMax = Math.ceil((yMax * 1.08) / 100) * 100;
    yMin = Math.floor((yMin * 1.12) / 100) * 100;
    const ySpan = Math.max(yMax - yMin, 100);

    const xAt = hr => padL + (cw * hr) / 23;
    const yAt = v => padT + ch * (1 - (v - yMin) / ySpan);

    let g = '';
    // Peak window shading
    const sx1 = xAt(pkStart), sx2 = xAt(Math.min(23, pkEnd));
    g += `<rect x="${sx1.toFixed(1)}" y="${padT}" width="${(sx2 - sx1).toFixed(1)}" height="${ch}" fill="#fef3c7" opacity="0.72"/>`;

    // Horizontal grid
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const val = yMin + (ySpan * i) / steps;
      const y = yAt(val);
      g += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${borderC}" stroke-dasharray="3,3" stroke-width="0.8"/>`;
      g += `<text x="${padL - 5}" y="${y + 3.5}" text-anchor="end" fill="${txtSoft}" font-size="9">${Math.round(val)}</text>`;
    }

    // Zero line
    const y0 = yAt(0);
    g += `<line x1="${padL}" y1="${y0}" x2="${W - padR}" y2="${y0}" stroke="#64748b" stroke-width="1"/>`;

    // Target contract dashed green line
    const yCc = yAt(targetCc);
    if (targetCc >= yMin && targetCc <= yMax) {
      g += `<line x1="${padL}" y1="${yCc}" x2="${W - padR}" y2="${yCc}" stroke="#059669" stroke-dasharray="5,4" stroke-width="1.8"/>`;
    }

    // Lines: original load, BESS, POI
    const origPts = profile.hours.map(p => `${xAt(p.hr).toFixed(1)},${yAt(p.origKw).toFixed(1)}`).join(' ');
    const bessPts = profile.hours.map(p => `${xAt(p.hr).toFixed(1)},${yAt(p.bessKw).toFixed(1)}`).join(' ');
    const poiPts = profile.hours.map(p => `${xAt(p.hr).toFixed(1)},${yAt(p.poiKw).toFixed(1)}`).join(' ');

    g += `<polyline fill="none" stroke="#0052cc" stroke-dasharray="4,3" stroke-width="1.8" points="${origPts}"/>`;
    g += `<polyline fill="none" stroke="#dc2626" stroke-width="1.8" points="${bessPts}"/>`;
    g += `<polyline fill="none" stroke="#d97706" stroke-width="2.2" points="${poiPts}"/>`;

    // X-axis labels
    [0, 6, 12, 18, 23].forEach(h => {
      const lbl = h === 23 ? '24:00' : `${String(h).padStart(2, '0')}:00`;
      g += `<text x="${xAt(h)}" y="${H - 8}" text-anchor="middle" fill="${txtSoft}" font-size="9">${lbl}</text>`;
    });

    $(elId).innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderCcSweepChart(sweep, optCc, selCc) {
    const W = 450, H = 236, padL = 48, padR = 44, padT = 22, padB = 36;
    const cw = W - padL - padR, ch = H - padT - padB;
    const txtSoft = cssVar('--text-soft'), borderC = cssVar('--border');

    if (!sweep.length) { $('chartCcSweep').innerHTML = ''; return; }

    const netVals = sweep.map(o => o.ccNetSav / 10000);
    const minNet = Math.min(0, ...netVals);
    const maxNet = Math.max(10, ...netVals) * 1.15;
    const spanNet = Math.max(maxNet - minNet, 1);

    const lineVals = sweep.map(o => o.roiPct);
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
      g += `<text x="${W - padR + 6}" y="${y + 4}" text-anchor="start" fill="#059669" font-size="9.5">${vL.toFixed(0)}%</text>`;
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
      pts.push({ x: cx, y: yLine(o.roiPct), o });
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
    g += `<line x1="${padL + 186}" y1="8" x2="${padL + 202}" y2="8" stroke="#059669" stroke-width="2.2"/><text x="${padL + 206}" y="12" fill="${txtSoft}" font-size="9.5">ROI %</text>`;

    $('chartCcSweep').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderSizingChart(rows, bestN, selN) {
    const W = 440, H = 236, padL = 46, padR = 44, padT = 22, padB = 36;
    const cw = W - padL - padR, ch = H - padT - padB;
    const maxRev = Math.max(...rows.map(r => r.totalRev), 1) * 1.15;
    const minRev = Math.min(0, ...rows.map(r => r.totalRev));
    const revSpan = Math.max(maxRev - minRev, 1);

    const lineVals = rows.map(r => r.roiPct);
    const minL = Math.floor(Math.min(...lineVals) - 2);
    const maxL = Math.max(minL + 4, Math.ceil(Math.max(...lineVals) + 2));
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
      pts.push({ x: cx, y: padT + ch * (1 - (r.roiPct - minL) / lSpan), val: r.roiPct, n: r.n });
    });

    g += `<polyline fill="none" stroke="#059669" stroke-width="2.4" points="${pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`;
    pts.forEach(p => {
      g += `<circle cx="${p.x}" cy="${p.y}" r="${p.n === bestN || p.n === selN ? 5 : 3.4}" fill="#fff" stroke="#059669" stroke-width="2.2"/>`;
      if (p.n === bestN) g += `<text x="${p.x}" y="${Math.max(18, p.y - 9)}" text-anchor="middle" fill="#059669" font-size="10" font-weight="800">${p.val.toFixed(1)}%</text>`;
    });
    g += `<rect x="${padL}" y="4" width="10" height="8" rx="2" fill="#0052cc"/><text x="${padL + 14}" y="12" fill="${txtSoft}" font-size="10">年淨效益（左軸）</text>`;
    g += `<line x1="${padL + 112}" y1="8" x2="${padL + 128}" y2="8" stroke="#059669" stroke-width="2.4"/><text x="${padL + 132}" y="12" fill="${txtSoft}" font-size="10">ROI %（右軸）</text>`;

    $('chartSizing').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
  }

  function renderRevenueChart(sel, includeAdr, includeReserve, meta) {
    const hasOm = sel.omYr > 0.01;
    $('revTotalBadge').textContent = (hasOm ? '淨 ' : '') + fmtWan(sel.totalRev) + ' / 年';
    const parts = [];
    if (includeAdr) parts.push('ADR');
    if (includeReserve) parts.push('表後即時備轉');
    const effNote = `DoD ${meta.dodPct}% / RTE ${meta.rtePct}%`;
    const omNote = hasOm ? `；百分比係相對毛效益 ${fmtWan(sel.grossRev)}（已扣維運 ${fmtWan(sel.omYr)}）` : '';
    $('revFootnote').textContent = parts.length > 0
      ? `註：${sel.n} 櫃 ${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh（${effNote}）；${parts.join('與')}為市場保守推估值${omNote}。`
      : `註：${sel.n} 櫃 ${fmtNum(sel.pNom)} kW / ${fmtNum(sel.eNom)} kWh（${effNote}）；目前僅計純表後電費節省${omNote}。`;

    const items = [
      { label: 'TOU 時間電價套利', sub: `移轉率 ${sel.transferPct.toFixed(1)}%`, val: sel.touSav, color: '#0052cc' },
      { label: 'CC 契約容量淨節費', sub: sel.dlbSuppressed ? 'DLB 抑制超約免罰' : (sel.penaltyYr > 0.01 ? '已扣除預估超約罰款' : '預估零超約罰款'), val: sel.ccNetSav, color: '#3b82f6' }
    ];
    if (includeReserve) items.push({ label: '表後即時備轉收益', sub: '聚合交易平台保守估算', val: sel.reserve, color: '#059669' });
    if (includeAdr) items.push({ label: 'ADR 需量交易平台', sub: '需量反應帳單扣減估算', val: sel.adr, color: '#10b981' });
    if (hasOm) items.push({ label: '年維運保險（扣項）', sub: `建置成本 × ${sel.omPct.toFixed(1)}%`, val: -sel.omYr, color: '#dc2626' });

    const denom = hasOm ? Math.max(sel.grossRev, 1) : Math.max(sel.totalRev, 1);
    const maxV = Math.max(...items.map(it => Math.abs(it.val)), denom, 1);
    const trackBg = cssVar('--bg-subtle'), txtC = cssVar('--text'), softC = cssVar('--text-soft');
    const rowH = 54, svgH = items.length * rowH + 14;
    const g = items.map((it, idx) => {
      const y = 12 + idx * rowH;
      const pct = (it.val / denom) * 100;
      const barW = Math.max(0, Math.min(1, Math.abs(it.val) / maxV)) * 215;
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
    const years = cf.years || 10;
    $('cfSub').textContent = `計入電池年衰減 ${meta.degPct}%｜年維運保險 ${meta.omPct.toFixed(1)}%`;

    const allVals = [...cf.buyCum, ...cf.clientCum, 0];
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

    g += `<polyline fill="none" stroke="#0052cc" stroke-width="2.6" points="${cf.buyCum.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')}"/>`;
    if (cf.pbDynamic && cf.pbDynamic <= years) {
      const px = xAt(cf.pbDynamic);
      g += `<circle cx="${px}" cy="${y0}" r="5" fill="#dc2626" stroke="#fff" stroke-width="1.8"/>`;
      g += `<text x="${px}" y="${y0 - 9}" text-anchor="middle" fill="#dc2626" font-size="10" font-weight="800">${cf.pbDynamic.toFixed(1)}年回本</text>`;
    }
    g += `<line x1="${padL}" y1="9" x2="${padL + 16}" y2="9" stroke="#0052cc" stroke-width="2.6"/><text x="${padL + 20}" y="12" fill="${txtSoft}" font-size="10">買斷累計淨現金流</text>`;
    g += `<line x1="${padL + 128}" y1="9" x2="${padL + 144}" y2="9" stroke="#059669" stroke-width="2.4" stroke-dasharray="4,2"/><text x="${padL + 148}" y="12" fill="${txtSoft}" font-size="10">客戶零出資累計分潤</text>`;
    g += `<polyline fill="none" stroke="#059669" stroke-width="2.4" stroke-dasharray="5,3" points="${cf.clientCum.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')}"/>`;

    $('chartCashflow').innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
    $('cfFootnote').textContent = `第 10 年累計：買斷淨利 ${fmtWan(cf.buyCum[years], 1)}元｜客戶零出資分潤 ${fmtWan(cf.clientCum[years], 1)}元｜動態回本：${cf.pbDynamic ? cf.pbDynamic.toFixed(2) + ' 年' : '超過 10 年'}`;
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
    // Source mode tabs (strictly mutually exclusive)
    $('tabSrcManual').addEventListener('click', () => setSourceMode('manual', true));
    $('tabSrcCsv').addEventListener('click', () => setSourceMode('csv', true));

    // CSV drag & drop + file picker
    const dz = $('csvDropzone');
    const fi = $('csvFileInput');
    dz.addEventListener('click', () => fi.click());
    dz.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); }
    });
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) handleCsvFile(e.dataTransfer.files[0]);
    });
    fi.addEventListener('change', e => {
      if (e.target.files?.length) handleCsvFile(e.target.files[0]);
      fi.value = '';
    });
    $('btnClearCsv').addEventListener('click', clearCsv);

    // Preset selector (manual mode)
    $('presetSelect').addEventListener('change', e => {
      applyTemplate(e.target.value);
      toast(`已載入：${state.templates[e.target.value].label}`);
      scheduleCalc();
    });

    $('tariffType').addEventListener('change', () => {
      const k = $('tariffType').value;
      const t = state.tariffs.tariffs[k];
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
      'nonsummerOffpeakKwh', 'nonsummerMaxKw', 'hasDlb', 'includeAdr', 'includeReserve',
      'excludeOverlapStart', 'cabinetSelect', 'cfgUnitKw', 'cfgUnitKwh', 'cfgCostPerKwh',
      'cfgBuildCostPerCabWan', 'cfgEpcFixedWan', 'cfgOmPct', 'cfgDod', 'cfgRte', 'cfgCv',
      'cfgDeg', 'cfgAdrPerKw', 'cfgResPerKw', 'cfgShaveFactor', 'cfgMaxCab', 'cfgClientShare',
      'cfgAllowPenalty'
    ];
    liveIds.forEach(id => {
      const el = $(id);
      if (!el) return;
      const resetManualCc = () => {
        if (id === 'cabinetSelect' || id === 'currentContractKw' || id === 'cfgAllowPenalty' || id === 'hasDlb') {
          state.manualContractKw = null;
        }
      };
      if (el.type === 'checkbox' || el.tagName === 'SELECT') {
        el.addEventListener('change', () => { resetManualCc(); scheduleCalc(); });
      } else {
        el.addEventListener('input', () => { resetManualCc(); scheduleCalc(); });
        el.addEventListener('change', () => { resetManualCc(); triggerCalc(); });
        el.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); resetManualCc(); triggerCalc(); }
        });
      }
    });

    $('btnRecalc')?.addEventListener('click', () => {
      clearTimeout(state.calcTimer);
      triggerCalc();
      toast('已強制重新計算 ROI');
    });

    // Manual target contract slider
    $('targetContractRange').addEventListener('input', e => {
      const val = Number(e.target.value);
      state.manualContractKw = val;
      $('targetContractLabel').textContent = `${fmtNum(val)} kW`;
      scheduleCalc();
    });
    $('targetContractRange').addEventListener('change', e => {
      state.manualContractKw = Number(e.target.value);
      triggerCalc();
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

    const resetCc = () => {
      state.manualContractKw = null;
      scheduleCalc();
      toast('已恢復自動推薦之最佳契約容量');
    };
    $('btnResetCc').addEventListener('click', resetCc);
    $('btnResetCcLeft').addEventListener('click', resetCc);

    $('btnResetParams').addEventListener('click', () => {
      fillParamInputs(state.baseParams);
      state.manualContractKw = null;
      scheduleCalc();
      toast('已將進階參數重設為預設值');
    });

    $('btnPrintPdf').addEventListener('click', () => window.print());

    $('btnTheme').addEventListener('click', () => {
      const root = document.documentElement;
      const toDark = root.getAttribute('data-theme') !== 'dark';
      root.setAttribute('data-theme', toDark ? 'dark' : 'light');
      $('btnTheme').textContent = toDark ? '淺色' : '深色';
      if (state.lastResult) renderDashboard(state.lastResult, collectInput());
    });
  }

  bootstrap();
})();
