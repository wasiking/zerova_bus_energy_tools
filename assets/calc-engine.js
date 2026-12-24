/**
 * ZEROVA BESS ROI — Calculation & 15-Min CSV Engine (Static Edition v4.2)
 * ----------------------------------------------------------------------
 * 所有計算公式與 15 分鐘需量逐點 SOC 模擬皆集中維護於此獨立檔案，不寫在 index.html 內：
 *   1. 四組台電電價（高壓電動車、低壓電動車、高壓二段式、高壓三段式）
 *   2. 模式 A：夏月／非夏月各擇一代表月份，依台電實際工作日數與曆日數年化（CV 常態截斷模型）
 *   3. 模式 B：匯入台電全年 15 分鐘需量表（CSV），支援 UTF-8 BOM / Big5 自動編碼辨識、
 *              非補零日期、24:00:00 正規化、尖離峰起始重疊刻修正（24 刻 / 25 刻切換）與逐點 SOC 模擬
 *   4. 獨立 ADR 需量反應與表後即時備轉開關、DLB 限流判斷
 *   5. 雙維度最佳化：自 800 kW 往下每 50 kW 掃描至 100 kW，支援手動滑桿調整與恢復最佳值
 */
(function (global) {
  function erf(x) {
    const sign = x >= 0 ? 1 : -1;
    const ax = Math.abs(x);
    const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741;
    const a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
    const t = 1.0 / (1.0 + p * ax);
    const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax);
    return sign * y;
  }
  const normCdf = z => 0.5 * (1.0 + erf(z / Math.SQRT2));
  const normPdf = z => Math.exp(-0.5 * z * z) / Math.sqrt(2.0 * Math.PI);

  function expectedCapped(cap, mu, cv) {
    if (mu <= 0 || cap <= 0) return 0;
    const sigma = mu * cv;
    if (sigma < 1e-6) return Math.min(cap, mu);
    const z = (cap - mu) / sigma;
    return mu * normCdf(z) - sigma * normPdf(z) + cap * (1 - normCdf(z));
  }

  const toNum = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  const clamp = (v, mn, mx) => Math.min(mx, Math.max(mn, v));

  function calcOverPenaltyMonthly(maxKw, cc, rateKw) {
    if (cc <= 0 || maxKw <= cc || rateKw <= 0) return 0;
    const over = maxKw - cc;
    const tier1 = Math.min(over, cc * 0.10);
    const tier2 = Math.max(0, over - cc * 0.10);
    return (tier1 * 2.0 + tier2 * 3.0) * rateKw;
  }

  function resolveTariff(type, bundle) {
    const tMap = bundle.tariffs || {};
    const key = tMap[type] ? type : 'EV_HV_2TIER';
    return { type: key, ...tMap[key] };
  }

  function resolveConfig(baseCfg, overrideCfg) {
    const merged = { ...baseCfg };
    if (overrideCfg && typeof overrideCfg === 'object') {
      const numKeys = [
        'unitKw', 'unitKwh', 'costPerKwh', 'buildCostPerCabWan',
        'epcFixed', 'dodPct', 'rtePct', 'cv', 'degPct', 'omPct',
        'adrPerKw', 'resPerKw', 'clientShare', 'shaveFactor', 'maxCabinets'
      ];
      numKeys.forEach(k => {
        if (overrideCfg[k] !== undefined && Number.isFinite(Number(overrideCfg[k]))) {
          merged[k] = Number(overrideCfg[k]);
        }
      });
      if (overrideCfg.costMode === 'per_kwh' || overrideCfg.costMode === 'per_cab') {
        merged.costMode = overrideCfg.costMode;
      }
      if (overrideCfg.allowPenaltyOpt !== undefined) {
        merged.allowPenaltyOpt = Boolean(overrideCfg.allowPenaltyOpt);
      }
    }
    return {
      unitKw: Math.max(10, toNum(merged.unitKw, 125)),
      unitKwh: Math.max(10, toNum(merged.unitKwh, 261)),
      costMode: merged.costMode === 'per_cab' ? 'per_cab' : 'per_kwh',
      costPerKwh: Math.max(0, toNum(merged.costPerKwh, 10000)),
      buildCostPerCabWan: Math.max(0, toNum(merged.buildCostPerCabWan, 361)),
      epcFixed: Math.max(0, toNum(merged.epcFixed, 5000000)),
      dodPct: clamp(toNum(merged.dodPct, 100), 50, 100),
      rtePct: clamp(toNum(merged.rtePct, 91), 60, 98),
      cv: clamp(toNum(merged.cv, 0.20), 0.01, 0.80),
      degPct: clamp(toNum(merged.degPct, 2.5), 0, 10),
      omPct: clamp(toNum(merged.omPct, 3), 0, 20),
      adrPerKw: Math.max(0, toNum(merged.adrPerKw, 400)),
      resPerKw: Math.max(0, toNum(merged.resPerKw, 500)),
      clientShare: clamp(toNum(merged.clientShare, 0.15), 0, 0.80),
      shaveFactor: clamp(toNum(merged.shaveFactor, 0.60), 0.20, 1.00),
      allowPenaltyOpt: Boolean(merged.allowPenaltyOpt),
      maxCabinets: Math.round(clamp(toNum(merged.maxCabinets, 8), 2, 12))
    };
  }

  function buildContractCandidates(currentCc, rules) {
    const startRule = toNum(rules?.searchStartKw, 800);
    const minHv = toNum(rules?.minHvContractKw, 100);
    const step = Math.max(10, toNum(rules?.stepKw, 50));

    const upper = Math.min(startRule, Math.floor(currentCc / step) * step);
    if (upper < minHv) {
      return {
        cands: [Math.max(10, Math.round(currentCc))],
        belowHvWarning: true,
        startCc: Math.max(10, Math.round(currentCc)),
        minCc: Math.max(10, Math.round(currentCc)),
        stepKw: step
      };
    }
    const cands = [];
    for (let cc = upper; cc >= minHv; cc -= step) {
      cands.push(cc);
    }
    return {
      cands,
      belowHvWarning: currentCc < minHv,
      startCc: upper,
      minCc: minHv,
      stepKw: step
    };
  }

  // =========================================================
  // Mode A: Manual Two-Month Representative Model
  // =========================================================
  function annualizeTwoMonths(input, rate, cal) {
    const wdMap = cal.workdaysByMonth;
    const dMap = cal.daysByMonth;
    const sWdTot = cal.summerWorkdays;
    const nsWdTot = cal.nonsummerWorkdays;
    const sDaysTot = cal.summerDays;
    const nsDaysTot = cal.nonsummerDays;

    const sM = clamp(Math.round(toNum(input.summerMonth, 7)), 6, 9);
    const nsMraw = Math.round(toNum(input.nonsummerMonth, 10));
    const nsM = [10, 11, 12, 1, 2, 3, 4, 5].includes(nsMraw) ? nsMraw : 10;

    const sWd = toNum(wdMap[String(sM)], 21);
    const sDays = toNum(dMap[String(sM)], 30);
    const nsWd = toNum(wdMap[String(nsM)], 21);
    const nsDays = toNum(dMap[String(nsM)], 30);

    const rawSPk = Math.max(0, toNum(input.summerPeakKwh, 0));
    const rawSSemi = rate.tiers === 3 ? Math.max(0, toNum(input.summerSemiKwh, 0)) : 0;
    const rawSOff = Math.max(0, toNum(input.summerOffpeakKwh, 0));
    const sMax = Math.max(0, toNum(input.summerMaxKw, 0));

    const rawNsPk = Math.max(0, toNum(input.nonsummerPeakKwh, 0));
    const rawNsOff = Math.max(0, toNum(input.nonsummerOffpeakKwh, 0));
    const nsMax = Math.max(0, toNum(input.nonsummerMaxKw, 0));

    const sPkYr = (rawSPk / sWd) * sWdTot;
    const sSemiYr = (rawSSemi / sWd) * sWdTot;
    const sOffYr = (rawSOff / sDays) * sDaysTot;

    const nsPkYr = (rawNsPk / nsWd) * nsWdTot;
    const nsOffYr = (rawNsOff / nsDays) * nsDaysTot;

    const totKwh = sPkYr + sSemiYr + sOffYr + nsPkYr + nsOffYr;
    const totPeakKwh = sPkYr + sSemiYr + nsPkYr;
    const peakPct = totKwh > 0 ? (totPeakKwh / totKwh) * 100 : 0;

    const alerts = [];
    if (nsM === 2) {
      alerts.push({
        type: 'danger',
        text: `提醒：非夏月選擇 2 月（春節連假僅約 ${nsWd} 個工作日），單月推算全年偏差較大，建議改用 10、11 或 4 月等常態月份。`
      });
    }
    if (totKwh <= 0) {
      alerts.push({ type: 'warn', text: '請輸入夏月與非夏月各一個代表月份的尖峰與離峰度數以開始試算。' });
    }

    return {
      sM, nsM, sWd, sDays, nsWd, nsDays,
      sPkYr, sSemiYr, sOffYr, nsPkYr, nsOffYr,
      sMax, nsMax, maxKw: Math.max(sMax, nsMax),
      totKwh, totPeakKwh, peakPct,
      alerts
    };
  }

  function calcCabinetEnergyManual(n, demand, rate, cfg, cal, pkMult = 1.0) {
    const pNom = n * cfg.unitKw;
    const eNom = n * cfg.unitKwh;
    const dod = cfg.dodPct / 100;
    const rte = cfg.rtePct / 100;
    const capAc = eNom * dod * Math.sqrt(rte);

    const sPkYr = demand.sPkYr * pkMult;
    const sSemiYr = demand.sSemiYr * pkMult;
    const nsPkYr = demand.nsPkYr * pkMult;

    const disSPk = expectedCapped(capAc, sPkYr / cal.summerWorkdays, cfg.cv) * cal.summerWorkdays;
    const remCapS = Math.max(0, capAc - disSPk / cal.summerWorkdays);
    const disSSemi = (rate.tiers === 3 && sSemiYr > 0)
      ? expectedCapped(remCapS, sSemiYr / cal.summerWorkdays, cfg.cv) * cal.summerWorkdays
      : 0;

    const disNs = expectedCapped(capAc, nsPkYr / cal.nonsummerWorkdays, cfg.cv) * cal.nonsummerWorkdays;
    const disTot = disSPk + disSSemi + disNs;
    const totTargetKwh = sPkYr + sSemiYr + nsPkYr;
    const transferPct = totTargetKwh > 0 ? (disTot / totTargetKwh) * 100 : 0;

    const spreadSPk = Math.max(0, rate.pkS - rate.offS / rte);
    const spreadSSemi = rate.tiers === 3 ? Math.max(0, rate.semiS - rate.offS / rte) : 0;
    const spreadNs = Math.max(0, rate.pkNS - rate.offNS / rte);
    const touSav = disSPk * spreadSPk + disSSemi * spreadSSemi + disNs * spreadNs;

    const equipCost = cfg.costMode === 'per_kwh'
      ? eNom * cfg.costPerKwh
      : n * cfg.buildCostPerCabWan * 10000;
    const capex = equipCost + cfg.epcFixed;

    return { n, pNom, eNom, capAc, rte, disTot, transferPct, touSav, equipCost, capex };
  }

  function evalCcOptionManual(ener, demand, rate, cfg, currentCc, cc, hasDlb, includeAdr, includeReserve) {
    const baseBasic = (4 * rate.basicS + 8 * rate.basicNS) * currentCc + 12 * rate.meterFee;
    const chgFloor = (ener.capAc / ener.rte) / 5.0;
    const opFloorS = demand.sMax > 0 ? Math.max(100, demand.sMax * (hasDlb ? 0.50 : 0.55)) : 100;
    const opFloorNS = demand.nsMax > 0 ? Math.max(100, demand.nsMax * (hasDlb ? 0.50 : 0.55)) : 100;

    const sShaved = demand.sMax > 0
      ? Math.max(chgFloor, hasDlb ? opFloorS : Math.max(demand.sMax - ener.pNom * cfg.shaveFactor, opFloorS))
      : chgFloor;
    const nsShaved = demand.nsMax > 0
      ? Math.max(chgFloor, hasDlb ? opFloorNS : Math.max(demand.nsMax - ener.pNom * cfg.shaveFactor, opFloorNS))
      : chgFloor;

    const penRaw = 4 * calcOverPenaltyMonthly(sShaved, cc, rate.basicS) + 8 * calcOverPenaltyMonthly(nsShaved, cc, rate.basicNS);
    const penaltyYr = penRaw;

    const basicFeeNoPen = (4 * rate.basicS + 8 * rate.basicNS) * cc + 12 * rate.meterFee;
    const basicFeeAfter = basicFeeNoPen + penaltyYr;
    const ccGrossSav = baseBasic - basicFeeNoPen;
    const ccNetSav = baseBasic - basicFeeAfter;

    const adr = includeAdr ? ener.pNom * cfg.adrPerKw : 0;
    const reserve = includeReserve ? ener.pNom * cfg.resPerKw : 0;

    const omYr = ener.capex * (cfg.omPct / 100);
    const pureBtm = ener.touSav + ccNetSav;
    const pureNetBtm = pureBtm - omYr;
    const grossRev = pureBtm + adr + reserve;
    const totalRev = grossRev - omYr;
    const roiPct = ener.capex > 0 ? (totalRev / ener.capex) * 100 : 0;
    const paybackYr = totalRev > 0 ? ener.capex / totalRev : null;
    const clientShare = totalRev * cfg.clientShare;
    const escoShare = totalRev * (1 - cfg.clientShare);
    const maxOverKw = Math.max(Math.max(0, sShaved - cc), Math.max(0, nsShaved - cc));

    return {
      n: ener.n, cc, pNom: ener.pNom, eNom: ener.eNom,
      transferPct: ener.transferPct, touSav: ener.touSav,
      ccGrossSav, penaltyYr, penaltyRawYr: penRaw, dlbSuppressed: false, ccNetSav,
      sShaved, nsShaved, maxPoiKw: Math.max(sShaved, nsShaved), maxOverKw, overCount: 0,
      adr, reserve, omPct: cfg.omPct, omYr, grossRev, pureBtm, pureNetBtm, totalRev, clientShare, chgFloor,
      capex: ener.capex, equipCost: ener.equipCost, epcFixed: cfg.epcFixed,
      roiPct,
      pureRoiPct: ener.capex > 0 ? (pureNetBtm / ener.capex) * 100 : 0,
      purePaybackYr: pureNetBtm > 0 ? ener.capex / pureNetBtm : null,
      paybackYr, escoShare,
      escoRoi: ener.capex > 0 ? (escoShare / ener.capex) * 100 : 0,
      escoPb: escoShare > 0 ? ener.capex / escoShare : null
    };
  }

  function pickBestCc(sweep, allowPenaltyOpt) {
    if (!allowPenaltyOpt) {
      const zeroPen = sweep.filter(o => o.penaltyYr <= 0.01);
      if (zeroPen.length > 0) return zeroPen.reduce((a, b) => (b.roiPct > a.roiPct ? b : a));
    }
    return sweep.reduce((a, b) => (b.roiPct > a.roiPct ? b : a));
  }

  function buildCashflow(sel, cfg) {
    const years = 10;
    const deg = cfg.degPct / 100;
    const omYr = Number.isFinite(sel.omYr) ? sel.omYr : sel.capex * (cfg.omPct / 100);
    const clientCum = [0];
    const buyCum = [-sel.capex];
    let pbDynamic = null;
    for (let y = 1; y <= years; y++) {
      const revY = sel.touSav * Math.pow(1 - deg, y - 1) + sel.ccNetSav + sel.adr + sel.reserve - omYr;
      clientCum.push(clientCum[y - 1] + revY * cfg.clientShare);
      const prev = buyCum[y - 1], curr = prev + revY;
      buyCum.push(curr);
      if (pbDynamic === null && prev < 0 && curr >= 0 && revY > 0) {
        pbDynamic = (y - 1) + Math.abs(prev) / revY;
      }
    }
    return { years, clientCum, buyCum, pbDynamic };
  }

  function calculate(rawInput, rawConfig, tariffBundle) {
    const cal = tariffBundle.calendar;
    const rate = resolveTariff(rawInput?.tariffType, tariffBundle);
    const cfg = resolveConfig(rawConfig || {}, rawInput?.overrideConfig);
    const demand = annualizeTwoMonths(rawInput || {}, rate, cal);

    const currentCc = Math.max(10, toNum(rawInput?.currentContractKw, 1000));
    const hasDlb = Boolean(rawInput?.hasDlb);
    const includeAdr = rawInput?.includeAdr !== undefined ? Boolean(rawInput.includeAdr) : true;
    const includeReserve = rawInput?.includeReserve !== undefined ? Boolean(rawInput.includeReserve) : true;

    const ccInfo = buildContractCandidates(currentCc, tariffBundle.hvContractRules);
    const baseEnergy = demand.sPkYr * rate.pkS
      + (rate.tiers === 3 ? demand.sSemiYr * rate.semiS : 0)
      + demand.sOffYr * rate.offS
      + demand.nsPkYr * rate.pkNS
      + demand.nsOffYr * rate.offNS;
    const baseBasic = (4 * rate.basicS + 8 * rate.basicNS) * currentCc + 12 * rate.meterFee;
    const baseTotal = baseEnergy + baseBasic;

    const allBundles = [];
    let bestCabIdx = 0;
    for (let n = 1; n <= cfg.maxCabinets; n++) {
      const ener = calcCabinetEnergyManual(n, demand, rate, cfg, cal, 1.0);
      const sweep = ccInfo.cands.map(cc => evalCcOptionManual(ener, demand, rate, cfg, currentCc, cc, hasDlb, includeAdr, includeReserve));
      const best = pickBestCc(sweep, cfg.allowPenaltyOpt);
      allBundles.push({ ener, best, sweep });
      if (best.roiPct > allBundles[bestCabIdx].best.roiPct) bestCabIdx = n - 1;
    }

    const bestCabinetN = bestCabIdx + 1;
    const cabChoice = rawInput?.cabinetSelect || 'auto';
    const selIdx = cabChoice === 'auto' ? bestCabIdx : clamp(Math.round(toNum(cabChoice, bestCabinetN)), 1, cfg.maxCabinets) - 1;
    const selBundle = allBundles[selIdx];

    let sel = selBundle.best;
    let isManualCc = false;
    if (rawInput?.manualContractKw !== null && rawInput?.manualContractKw !== undefined && rawInput?.manualContractKw !== '') {
      const found = selBundle.sweep.find(o => o.cc === Math.round(toNum(rawInput.manualContractKw, -1)));
      if (found) { sel = found; isManualCc = true; }
    }

    const eLow = calcCabinetEnergyManual(sel.n, demand, rate, cfg, cal, 0.85);
    const eHigh = calcCabinetEnergyManual(sel.n, demand, rate, cfg, cal, 1.15);
    const sLow = evalCcOptionManual(eLow, demand, rate, cfg, currentCc, sel.cc, hasDlb, includeAdr, includeReserve);
    const sHigh = evalCcOptionManual(eHigh, demand, rate, cfg, currentCc, sel.cc, hasDlb, includeAdr, includeReserve);

    const bloatedThreshold = Math.max(demand.maxKw * 1.15, 800);
    const isBloatedContract = demand.maxKw > 0 && currentCc > bloatedThreshold;
    const passiveCcSav = isBloatedContract
      ? (4 * rate.basicS + 8 * rate.basicNS) * (currentCc - Math.max(800, Math.ceil(demand.maxKw / 50) * 50))
      : 0;

    return {
      sourceMode: 'manual',
      meta: {
        unitKw: cfg.unitKw, unitKwh: cfg.unitKwh, costMode: cfg.costMode,
        maxCabinets: cfg.maxCabinets, clientShare: cfg.clientShare, degPct: cfg.degPct, omPct: cfg.omPct, dodPct: cfg.dodPct, rtePct: cfg.rtePct,
        ccStart: ccInfo.startCc, ccMin: ccInfo.minCc, ccStep: ccInfo.stepKw,
        belowHvWarning: ccInfo.belowHvWarning, allowPenaltyOpt: cfg.allowPenaltyOpt, isManualCc
      },
      config: cfg,
      tariff: rate,
      demand: {
        ...demand, currentCc, targetCc: sel.cc, optimalCcForSelN: selBundle.best.cc,
        hasDlb, includeAdr, includeReserve, baseEnergy, baseBasic, baseTotal,
        isBloatedContract, passiveCcSav
      },
      bestCabinetN,
      bestCombo: { n: allBundles[bestCabIdx].best.n, cc: allBundles[bestCabIdx].best.cc, roiPct: allBundles[bestCabIdx].best.roiPct },
      selected: sel,
      cabinetRows: allBundles.map(b => b.best),
      ccSweep: selBundle.sweep,
      sensitivity: { low: sLow, base: sel, high: sHigh },
      cashflow: buildCashflow(sel, cfg)
    };
  }

  // =========================================================
  // Mode B: Taipower 15-Minute Demand CSV Parser & Simulator
  // =========================================================
  function splitCsvLine(line) {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (ch === ',' && !inQ) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function normalizeDateParts(raw) {
    const s = String(raw || '').trim();
    const m = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (!m) return null;
    const yr = Number(m[1]), mo = Number(m[2]), dy = Number(m[3]);
    if (mo < 1 || mo > 12 || dy < 1 || dy > 31) return null;
    const key = `${yr}/${String(mo).padStart(2, '0')}/${String(dy).padStart(2, '0')}`;
    return { yr, mo, dy, key };
  }

  function normalizeTimeMinutes(raw) {
    const s = String(raw || '').trim();
    const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 24 || (hh === 24 && mm > 0) || mm > 59) return null;
    const label = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    return { hh, mm, totalMin: hh * 60 + mm, label };
  }

  function findColIndex(headers, matcher) {
    return headers.findIndex(h => matcher(h.replace(/\s+/g, '')));
  }

  function parseDemandCsv(text, fileName = 'uploaded.csv') {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const lines = clean.split(/\r?\n/);
    let headerIdx = -1;
    let headers = [];

    for (let i = 0; i < Math.min(10, lines.length); i++) {
      const ln = lines[i].trim();
      if (!ln) continue;
      const cols = splitCsvLine(ln).map(c => c.trim());
      if (cols.some(c => c.includes('日期')) && cols.some(c => c.includes('需量'))) {
        headerIdx = i;
        headers = cols;
        break;
      }
    }
    if (headerIdx < 0) {
      throw new Error('找不到「日期」與「需量(kW)」欄位，請確認為台電 15 分鐘需量表 CSV 格式。');
    }

    const idxDate = findColIndex(headers, h => h.includes('日期'));
    const idxTime = findColIndex(headers, h => h.includes('時間'));
    const idxPeriod = findColIndex(headers, h => h.includes('時段'));
    const idxDemand = findColIndex(headers, h => h.includes('需量') && !h.includes('尖峰') && !h.includes('離峰') && !h.includes('契約'));
    const idxContract = findColIndex(headers, h => h.includes('經常契約'));
    const idxPeak = findColIndex(headers, h => h.includes('尖峰') && !h.includes('半尖峰') && !h.includes('週六'));
    const idxSemi = findColIndex(headers, h => h.includes('半尖峰') && !h.includes('週六'));
    const idxSatSemi = findColIndex(headers, h => h.includes('週六'));
    const idxOff = findColIndex(headers, h => h.includes('離峰'));
    const idxSolar = findColIndex(headers, h => h.includes('太陽') || h.includes('光電'));

    if (idxDate < 0 || idxTime < 0 || idxDemand < 0) {
      throw new Error('CSV 缺少必要欄位（日期、時間、需量(kW)）。');
    }

    const rawRows = [];
    const dateMap = new Map();
    const dateStrings = [];
    const dateHasPeak = [];
    let contractFromCsv = 0;
    let hasSemiData = false;
    let hasSatSemiData = false;
    let solarNonZeroCount = 0;
    let solarTotalKwh = 0;
    let solarMaxKw = 0;
    let zeroDemandCount = 0;
    let overlapCount = 0;
    let minLoad = Infinity;
    let maxLoad = 0;
    let sumLoad = 0;

    for (let i = headerIdx + 1; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (!ln) continue;
      const cols = splitCsvLine(ln);
      const dp = normalizeDateParts(cols[idxDate]);
      const tp = normalizeTimeMinutes(cols[idxTime]);
      if (!dp || !tp) continue;

      const loadVal = Number(String(cols[idxDemand] ?? '').replace(/,/g, '').trim());
      if (!Number.isFinite(loadVal)) continue;

      let dIdx = dateMap.get(dp.key);
      if (dIdx === undefined) {
        dIdx = dateStrings.length;
        dateMap.set(dp.key, dIdx);
        dateStrings.push(dp.key);
        dateHasPeak.push(false);
      }

      if (contractFromCsv === 0 && idxContract >= 0) {
        const cv = Number(String(cols[idxContract] ?? '').replace(/,/g, '').trim());
        if (Number.isFinite(cv) && cv > 0) contractFromCsv = cv;
      }

      const periodStr = idxPeriod >= 0 ? String(cols[idxPeriod] ?? '').trim() : '';
      const pkCell = idxPeak >= 0 ? String(cols[idxPeak] ?? '').trim() : '';
      const semiCell = idxSemi >= 0 ? String(cols[idxSemi] ?? '').trim() : '';
      const satCell = idxSatSemi >= 0 ? String(cols[idxSatSemi] ?? '').trim() : '';
      const offCell = idxOff >= 0 ? String(cols[idxOff] ?? '').trim() : '';
      const solarVal = idxSolar >= 0 ? Number(String(cols[idxSolar] ?? '').replace(/,/g, '').trim()) : 0;

      if (semiCell !== '' && Number.isFinite(Number(semiCell))) hasSemiData = true;
      if (satCell !== '' && Number.isFinite(Number(satCell))) hasSatSemiData = true;
      if (Number.isFinite(solarVal) && solarVal > 0) {
        solarNonZeroCount++;
        solarTotalKwh += solarVal * 0.25;
        if (solarVal > solarMaxKw) solarMaxKw = solarVal;
      }

      // Raw tier code: 0 = off-peak, 1 = peak, 2 = semi-peak, 3 = sat semi-peak
      let tier = 0;
      if (periodStr.includes('週六')) tier = 3;
      else if (periodStr.includes('半尖峰')) tier = 2;
      else if (periodStr.includes('尖峰')) tier = 1;
      else if (periodStr.includes('離峰')) tier = 0;
      else if (pkCell !== '') tier = 1;
      else if (semiCell !== '') tier = 2;
      else if (satCell !== '') tier = 3;

      const isSum = (dp.mo >= 6 && dp.mo <= 9) ? 1 : 0;
      const bothPopulated = (pkCell !== '' && offCell !== '');
      const isOverlapTick = (tier === 1 && bothPopulated) ? 1 : 0;
      if (isOverlapTick) overlapCount++;

      // Boundary start tick: 16:00 (960) summer, 15:00 (900) non-summer
      const isStartBoundary = (tier === 1 && bothPopulated && ((isSum && tp.totalMin === 960) || (!isSum && tp.totalMin === 900))) ? 1 : 0;

      if (tier === 1 || tier === 2) dateHasPeak[dIdx] = true;
      if (loadVal === 0) zeroDemandCount++;
      if (loadVal < minLoad) minLoad = loadVal;
      if (loadVal > maxLoad) maxLoad = loadVal;
      sumLoad += loadVal;

      // Hour bucket 0..23 mapping: 00:15..01:00 -> 0, 23:15..24:00 -> 23
      const hr = Math.min(23, Math.max(0, tp.mm === 0 ? tp.hh - 1 : tp.hh));

      rawRows.push({ dIdx, mo: dp.mo, isSum, totalMin: tp.totalMin, hr, loadVal, tier, isStartBoundary });
    }

    const N = rawRows.length;
    if (N < 96) {
      throw new Error('有效 15 分鐘資料筆數過少（少於 1 天），請確認檔案內容。');
    }

    const loads = new Float64Array(N);
    const months = new Uint8Array(N);
    const isSummer = new Uint8Array(N);
    const minutes = new Uint16Array(N);
    const hours = new Uint8Array(N);
    const tierRaw = new Uint8Array(N);
    const isStartBoundary = new Uint8Array(N);
    const isWorkday = new Uint8Array(N);
    const dateIdx = new Uint16Array(N);

    for (let i = 0; i < N; i++) {
      const r = rawRows[i];
      loads[i] = r.loadVal;
      months[i] = r.mo;
      isSummer[i] = r.isSum;
      minutes[i] = r.totalMin;
      hours[i] = r.hr;
      tierRaw[i] = r.tier;
      isStartBoundary[i] = r.isStartBoundary;
      isWorkday[i] = dateHasPeak[r.dIdx] ? 1 : 0;
      dateIdx[i] = r.dIdx;
    }

    const sortedDates = [...dateStrings].sort();
    const minDate = sortedDates[0];
    const maxDate = sortedDates[sortedDates.length - 1];
    const totalDays = dateStrings.length;
    const summerDateSet = new Set();
    const nsDateSet = new Set();
    let summerWorkdays = 0;
    let nsWorkdays = 0;
    for (let d = 0; d < totalDays; d++) {
      const mo = Number(dateStrings[d].slice(5, 7));
      const isS = mo >= 6 && mo <= 9;
      if (isS) {
        summerDateSet.add(d);
        if (dateHasPeak[d]) summerWorkdays++;
      } else {
        nsDateSet.add(d);
        if (dateHasPeak[d]) nsWorkdays++;
      }
    }

    return {
      fileName,
      rowCount: N,
      totalDays,
      minDate,
      maxDate,
      contractFromCsv,
      hasSemiData,
      hasSatSemiData,
      solarNonZeroCount,
      solarTotalKwh,
      solarMaxKw,
      zeroDemandCount,
      overlapCount,
      minLoad: minLoad === Infinity ? 0 : minLoad,
      maxLoad,
      meanLoad: sumLoad / N,
      summerWorkdays,
      nsWorkdays,
      totalWorkdays: summerWorkdays + nsWorkdays,
      dateStrings,
      loads, months, isSummer, minutes, hours, tierRaw, isStartBoundary, isWorkday, dateIdx
    };
  }

  function decodeCsvBuffer(arrayBuffer) {
    const u8 = new Uint8Array(arrayBuffer);
    let text = '';
    try {
      text = new TextDecoder('utf-8', { fatal: false }).decode(u8);
    } catch {
      text = '';
    }
    if (text.includes('日期') && text.includes('需量')) {
      return { text, encoding: 'UTF-8' };
    }
    try {
      const big5Text = new TextDecoder('big5').decode(u8);
      if (big5Text.includes('日期') && big5Text.includes('需量')) {
        return { text: big5Text, encoding: 'Big5' };
      }
    } catch {
      // Browser does not support big5 decoder
    }
    return { text, encoding: 'UTF-8' };
  }

  function formatMinLabel(totalMin) {
    const hh = Math.floor(totalMin / 60);
    const mm = totalMin % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  function buildEffectiveTierAndRate(csv, rate, excludeOverlapStart) {
    const N = csv.rowCount;
    const effTier = new Uint8Array(N); // 0=off, 1=peak, 2=semi
    const rates = new Float64Array(N);
    const isS = csv.isSummer;
    const tr = csv.tierRaw;
    const sb = csv.isStartBoundary;
    const is3Tier = rate.tiers === 3;

    let baseEnergy = 0;
    let totalKwh = 0;
    let peakKwh = 0;
    let semiKwh = 0;
    let offKwh = 0;
    let sPkKwh = 0, sSemiKwh = 0, sOffKwh = 0;
    let nsPkKwh = 0, nsOffKwh = 0;

    // Daily peak kWh for CV diagnostic
    const dayPkMap = new Float64Array(csv.totalDays);

    for (let i = 0; i < N; i++) {
      const load = csv.loads[i];
      const kwh = load * 0.25;
      totalKwh += kwh;
      let t = tr[i];
      if (excludeOverlapStart && sb[i] === 1) {
        t = 0;
      }
      // Map sat semi-peak (3) to off-peak if no dedicated column in tariff
      if (t === 3) t = 0;
      effTier[i] = t;

      const summer = isS[i] === 1;
      let rt = 0;
      if (summer) {
        if (t === 1) { rt = rate.pkS; peakKwh += kwh; sPkKwh += kwh; dayPkMap[csv.dateIdx[i]] += kwh; }
        else if (t === 2 && is3Tier) { rt = rate.semiS; semiKwh += kwh; sSemiKwh += kwh; dayPkMap[csv.dateIdx[i]] += kwh; }
        else if (t === 2) { rt = rate.pkS; peakKwh += kwh; sPkKwh += kwh; dayPkMap[csv.dateIdx[i]] += kwh; }
        else { rt = rate.offS; offKwh += kwh; sOffKwh += kwh; }
      } else {
        if (t === 1 || t === 2) { rt = rate.pkNS; peakKwh += kwh; nsPkKwh += kwh; dayPkMap[csv.dateIdx[i]] += kwh; }
        else { rt = rate.offNS; offKwh += kwh; nsOffKwh += kwh; }
      }
      rates[i] = rt;
      baseEnergy += kwh * rt;
    }

    // Workday daily peak CV
    const wdPks = [];
    for (let d = 0; d < csv.totalDays; d++) {
      if (dayPkMap[d] > 0) wdPks.push(dayPkMap[d]);
    }
    let pkMean = 0, pkStd = 0, pkCv = 0;
    if (wdPks.length > 0) {
      pkMean = wdPks.reduce((a, b) => a + b, 0) / wdPks.length;
      if (wdPks.length > 1) {
        const varSum = wdPks.reduce((a, b) => a + (b - pkMean) * (b - pkMean), 0);
        pkStd = Math.sqrt(varSum / (wdPks.length - 1));
        pkCv = pkMean > 0 ? pkStd / pkMean : 0;
      }
    }

    // Top 5 raw demand spikes
    const rawIdx = [];
    const thresh = Math.max(0, csv.maxLoad * 0.65);
    for (let i = 0; i < N; i++) {
      if (csv.loads[i] >= thresh) rawIdx.push(i);
    }
    rawIdx.sort((a, b) => csv.loads[b] - csv.loads[a]);
    const rawTopEvents = rawIdx.slice(0, 5).map(i => ({
      date: csv.dateStrings[csv.dateIdx[i]],
      time: formatMinLabel(csv.minutes[i]),
      tierLabel: effTier[i] === 1 ? '尖峰' : (effTier[i] === 2 ? '半尖峰' : '離峰'),
      kw: csv.loads[i]
    }));

    return {
      effTier, rates, baseEnergy, totalKwh,
      peakKwh, semiKwh, offKwh,
      sPkKwh, sSemiKwh, sOffKwh, nsPkKwh, nsOffKwh,
      totPeakKwh: peakKwh + semiKwh,
      peakPct: totalKwh > 0 ? ((peakKwh + semiKwh) / totalKwh) * 100 : 0,
      pkMean, pkStd, pkCv,
      rawTopEvents
    };
  }

  function simulateCsvPointwise(csv, effData, rate, cfg, currentCc, n, cc, hasDlb, includeAdr, includeReserve, detailed) {
    const N = csv.rowCount;
    const loads = csv.loads;
    const months = csv.months;
    const isS = csv.isSummer;
    const minutes = csv.minutes;
    const hours = csv.hours;
    const isWd = csv.isWorkday;
    const effTier = effData.effTier;
    const rates = effData.rates;

    const pNom = n * cfg.unitKw;
    const pMax = pNom;
    const eNom = n * cfg.unitKwh;
    const dod = cfg.dodPct / 100;
    const rte = cfg.rtePct / 100;
    const eUsable = eNom * dod;
    const eff = Math.sqrt(rte);
    const invEff = 1.0 / eff;
    const chgFloor = (eUsable * invEff) / 5.0; // AC power needed to replenish usable energy over 5h off-peak window
    const is3Tier = rate.tiers === 3;

    let soc = eUsable;
    let newEnergy = 0;
    let newPkKwh = 0;
    let origPkKwh = 0;
    let maxPoiKw = 0;
    let sMaxPoi = 0;
    let nsMaxPoi = 0;
    let overCount = 0;

    const monthPoiMax = new Float64Array(13);
    const monthRawMax = new Float64Array(13);
    const monthKwh = detailed ? new Float64Array(13) : null;
    const monthPkKwh = detailed ? new Float64Array(13) : null;
    const monthSemiKwh = detailed ? new Float64Array(13) : null;
    const monthOffKwh = detailed ? new Float64Array(13) : null;
    const monthPkMax = detailed ? new Float64Array(13) : null;
    const monthOffMax = detailed ? new Float64Array(13) : null;
    const monthDays = detailed ? Array.from({ length: 13 }, () => new Set()) : null;
    const monthWds = detailed ? Array.from({ length: 13 }, () => new Set()) : null;

    // Detailed 24h weekday profiles
    const sHrOrig = detailed ? new Float64Array(24) : null;
    const sHrBess = detailed ? new Float64Array(24) : null;
    const sHrPoi = detailed ? new Float64Array(24) : null;
    const sHrCnt = detailed ? new Uint32Array(24) : null;
    const nsHrOrig = detailed ? new Float64Array(24) : null;
    const nsHrBess = detailed ? new Float64Array(24) : null;
    const nsHrPoi = detailed ? new Float64Array(24) : null;
    const nsHrCnt = detailed ? new Uint32Array(24) : null;

    const overCandidates = detailed ? [] : null;
    const topPoiPool = detailed ? [] : null;

    for (let i = 0; i < N; i++) {
      const load = loads[i];
      const mo = months[i];
      const summer = isS[i] === 1;
      const minT = minutes[i];
      const tier = effTier[i];
      const rt = rates[i];

      let bess = 0;
      if (tier === 1) {
        // Peak: discharge up to load, pMax, SOC
        const maxD = (soc * eff) / 0.25;
        const d = Math.min(load, pMax, maxD);
        bess = -d;
        soc -= (d * 0.25) * invEff;
        if (soc < 0) soc = 0;
      } else if (tier === 2 && !summer) {
        // Non-summer semi-peak / peak
        const maxD = (soc * eff) / 0.25;
        const d = Math.min(load, pMax, maxD);
        bess = -d;
        soc -= (d * 0.25) * invEff;
        if (soc < 0) soc = 0;
      } else if (tier === 2 && summer && is3Tier) {
        // Summer 3-tier semi-peak: after peak (22:00-24:00) discharge for arbitrage; before peak only shave > cc
        if (minT > 1320) {
          const maxD = (soc * eff) / 0.25;
          const d = Math.min(load, pMax, maxD);
          bess = -d;
          soc -= (d * 0.25) * invEff;
          if (soc < 0) soc = 0;
        } else if (load > cc) {
          const maxD = (soc * eff) / 0.25;
          const d = Math.min(load - cc, pMax, maxD);
          bess = -d;
          soc -= (d * 0.25) * invEff;
          if (soc < 0) soc = 0;
        }
      } else {
        // Off-peak
        if (load > cc) {
          const maxD = (soc * eff) / 0.25;
          const d = Math.min(load - cc, pMax, maxD);
          bess = -d;
          soc -= (d * 0.25) * invEff;
          if (soc < 0) soc = 0;
        } else if (minT >= 60 && minT <= 330 && soc < eUsable - 0.01) {
          const headroom = Math.max(0, cc - load);
          const maxC = ((eUsable - soc) * invEff) / 0.25;
          const c = Math.min(pMax, headroom, maxC);
          bess = c;
          soc += (c * 0.25) * eff;
          if (soc > eUsable) soc = eUsable;
        }
      }

      const poi = load + bess;
      const kwhOrig = load * 0.25;
      const kwhPoi = poi * 0.25;
      newEnergy += kwhPoi * rt;

      if (tier === 1 || tier === 2) {
        origPkKwh += kwhOrig;
        newPkKwh += kwhPoi;
      }

      if (poi > maxPoiKw) maxPoiKw = poi;
      if (summer && poi > sMaxPoi) sMaxPoi = poi;
      if (!summer && poi > nsMaxPoi) nsMaxPoi = poi;
      if (poi > monthPoiMax[mo]) monthPoiMax[mo] = poi;
      if (load > monthRawMax[mo]) monthRawMax[mo] = load;
      if (poi > cc + 0.5) overCount++;

      if (detailed) {
        const dId = csv.dateIdx[i];
        monthDays[mo].add(dId);
        if (isWd[i]) monthWds[mo].add(dId);
        monthKwh[mo] += kwhOrig;
        if (tier === 1) {
          monthPkKwh[mo] += kwhOrig;
          if (load > monthPkMax[mo]) monthPkMax[mo] = load;
        } else if (tier === 2) {
          monthSemiKwh[mo] += kwhOrig;
          if (load > monthPkMax[mo]) monthPkMax[mo] = load;
        } else {
          monthOffKwh[mo] += kwhOrig;
          if (load > monthOffMax[mo]) monthOffMax[mo] = load;
        }

        if (isWd[i]) {
          const h = hours[i];
          if (summer) {
            sHrOrig[h] += load; sHrBess[h] += bess; sHrPoi[h] += poi; sHrCnt[h]++;
          } else {
            nsHrOrig[h] += load; nsHrBess[h] += bess; nsHrPoi[h] += poi; nsHrCnt[h]++;
          }
        }

        const socPct = (soc / eNom) * 100 + (1 - dod) * 100;
        if (poi > cc + 0.5) {
          overCandidates.push({
            date: csv.dateStrings[dId],
            time: formatMinLabel(minT),
            tierLabel: tier === 1 ? '尖峰' : (tier === 2 ? '半尖峰' : '離峰'),
            rawKw: load,
            bessKw: bess,
            poiKw: poi,
            overKw: poi - cc,
            socPct
          });
        }
        if (poi >= Math.max(cc * 0.50, maxPoiKw * 0.72)) {
          topPoiPool.push({
            date: csv.dateStrings[dId],
            time: formatMinLabel(minT),
            tierLabel: tier === 1 ? '尖峰' : (tier === 2 ? '半尖峰' : '離峰'),
            rawKw: load,
            bessKw: bess,
            poiKw: poi,
            overKw: Math.max(0, poi - cc),
            socPct
          });
          if (topPoiPool.length > 60) {
            topPoiPool.sort((a, b) => b.poiKw - a.poiKw);
            topPoiPool.length = 15;
          }
        }
      }
    }

    const baseBasic = (4 * rate.basicS + 8 * rate.basicNS) * currentCc + 12 * rate.meterFee;
    const basicFeeNoPen = (4 * rate.basicS + 8 * rate.basicNS) * cc + 12 * rate.meterFee;

    let penaltyRawYr = 0;
    for (let m = 1; m <= 12; m++) {
      if (monthPoiMax[m] > cc) {
        const rKw = (m >= 6 && m <= 9) ? rate.basicS : rate.basicNS;
        penaltyRawYr += calcOverPenaltyMonthly(monthPoiMax[m], cc, rKw);
      }
    }

    // With DLB ON and contract >= max(100, chgFloor, 50% of peak raw demand), DLB caps spikes cleanly
    const dlbMinCc = Math.max(100, chgFloor, csv.maxLoad * 0.50);
    const dlbSuppressed = Boolean(hasDlb && cc >= dlbMinCc && penaltyRawYr > 0.01);
    const penaltyYr = dlbSuppressed ? 0 : penaltyRawYr;

    const ccGrossSav = baseBasic - basicFeeNoPen;
    const ccNetSav = ccGrossSav - penaltyYr;
    const touSav = Math.max(0, effData.baseEnergy - newEnergy);
    const transferPct = origPkKwh > 0 ? ((origPkKwh - newPkKwh) / origPkKwh) * 100 : 0;

    const adr = includeAdr ? pMax * cfg.adrPerKw : 0;
    const reserve = includeReserve ? pMax * cfg.resPerKw : 0;
    const equipCost = cfg.costMode === 'per_kwh' ? eNom * cfg.costPerKwh : n * cfg.buildCostPerCabWan * 10000;
    const capex = equipCost + cfg.epcFixed;

    const omYr = capex * (cfg.omPct / 100);
    const pureBtm = touSav + ccNetSav;
    const pureNetBtm = pureBtm - omYr;
    const grossRev = pureBtm + adr + reserve;
    const totalRev = grossRev - omYr;
    const roiPct = capex > 0 ? (totalRev / capex) * 100 : 0;
    const paybackYr = totalRev > 0 ? capex / totalRev : null;
    const clientShare = totalRev * cfg.clientShare;
    const escoShare = totalRev * (1 - cfg.clientShare);

    const summary = {
      n, cc, pNom, eNom, transferPct,
      touSav, ccGrossSav, penaltyYr, penaltyRawYr, dlbSuppressed, dlbMinCc, ccNetSav,
      sShaved: sMaxPoi, nsShaved: nsMaxPoi, maxPoiKw,
      maxOverKw: Math.max(0, maxPoiKw - cc),
      overCount: dlbSuppressed ? 0 : overCount,
      rawOverCount: overCount,
      adr, reserve, omPct: cfg.omPct, omYr, grossRev, pureBtm, pureNetBtm, totalRev, clientShare, chgFloor,
      capex, equipCost, epcFixed: cfg.epcFixed,
      roiPct,
      pureRoiPct: capex > 0 ? (pureNetBtm / capex) * 100 : 0,
      purePaybackYr: pureNetBtm > 0 ? capex / pureNetBtm : null,
      paybackYr, escoShare,
      escoRoi: capex > 0 ? (escoShare / capex) * 100 : 0,
      escoPb: escoShare > 0 ? capex / escoShare : null
    };

    if (!detailed) return summary;

    // Build detailed outputs for UI
    const monthlyStats = [];
    for (let m = 1; m <= 12; m++) {
      const days = monthDays[m].size;
      if (days === 0) continue;
      const rKw = (m >= 6 && m <= 9) ? rate.basicS : rate.basicNS;
      const mPen = monthPoiMax[m] > cc ? calcOverPenaltyMonthly(monthPoiMax[m], cc, rKw) : 0;
      monthlyStats.push({
        m,
        days,
        workdays: monthWds[m].size,
        totalKwh: monthKwh[m],
        peakKwh: monthPkKwh[m],
        semiKwh: monthSemiKwh[m],
        offKwh: monthOffKwh[m],
        peakPct: monthKwh[m] > 0 ? ((monthPkKwh[m] + monthSemiKwh[m]) / monthKwh[m]) * 100 : 0,
        rawMaxKw: monthRawMax[m],
        pkMaxKw: monthPkMax[m],
        offMaxKw: monthOffMax[m],
        poiMaxKw: monthPoiMax[m],
        penalty: mPen
      });
    }

    const buildProfile = (orig, bess, poi, cnt) => {
      const arr = [];
      let peakOrig = 0, peakPoi = 0;
      for (let h = 0; h < 24; h++) {
        const c = cnt[h] || 1;
        const o = orig[h] / c, b = bess[h] / c, p = poi[h] / c;
        arr.push({ hr: h, origKw: o, bessKw: b, poiKw: p });
        if (o > peakOrig) peakOrig = o;
        if (p > peakPoi) peakPoi = p;
      }
      return { hours: arr, peakOrig, peakPoi };
    };

    const sProfile = buildProfile(sHrOrig, sHrBess, sHrPoi, sHrCnt);
    const nsProfile = buildProfile(nsHrOrig, nsHrBess, nsHrPoi, nsHrCnt);

    // Peak window average comparison (Summer 16-21hr, Non-summer 15-20hr)
    const getWinMax = (prof, startH, endH) => {
      let oMax = 0, pMax = 0;
      for (let h = startH; h <= endH; h++) {
        if (prof.hours[h].origKw > oMax) oMax = prof.hours[h].origKw;
        if (prof.hours[h].poiKw > pMax) pMax = prof.hours[h].poiKw;
      }
      return { oMax, pMax };
    };
    const sWin = getWinMax(sProfile, 16, 21);
    const nsWin = getWinMax(nsProfile, 15, 20);

    overCandidates.sort((a, b) => b.poiKw - a.poiKw);
    topPoiPool.sort((a, b) => b.poiKw - a.poiKw);
    const displayEvents = overCandidates.length > 0 ? overCandidates.slice(0, 20) : topPoiPool.slice(0, 10);

    return {
      summary,
      monthlyStats,
      summerProfile: { ...sProfile, dayCount: csv.summerWorkdays, winOrigMax: sWin.oMax, winPoiMax: sWin.pMax },
      nonsummerProfile: { ...nsProfile, dayCount: csv.nsWorkdays, winOrigMax: nsWin.oMax, winPoiMax: nsWin.pMax },
      events: displayEvents,
      isOverEvents: overCandidates.length > 0,
      rawTopEvents: effData.rawTopEvents
    };
  }

  function calculateFromCsv(csv, rawInput, rawConfig, tariffBundle) {
    const rate = resolveTariff(rawInput?.tariffType, tariffBundle);
    const cfg = resolveConfig(rawConfig || {}, rawInput?.overrideConfig);
    const excludeOverlapStart = rawInput?.excludeOverlapStart !== undefined ? Boolean(rawInput.excludeOverlapStart) : true;
    const effData = buildEffectiveTierAndRate(csv, rate, excludeOverlapStart);

    const currentCc = Math.max(10, toNum(rawInput?.currentContractKw, csv.contractFromCsv || 1000));
    const hasDlb = Boolean(rawInput?.hasDlb);
    const includeAdr = rawInput?.includeAdr !== undefined ? Boolean(rawInput.includeAdr) : true;
    const includeReserve = rawInput?.includeReserve !== undefined ? Boolean(rawInput.includeReserve) : true;

    const ccInfo = buildContractCandidates(currentCc, tariffBundle.hvContractRules);
    const baseBasic = (4 * rate.basicS + 8 * rate.basicNS) * currentCc + 12 * rate.meterFee;
    const baseTotal = effData.baseEnergy + baseBasic;

    // 2D sweep across n=1..maxCabinets and cc=800->100 step 50
    const allBundles = [];
    let bestCabIdx = 0;
    for (let n = 1; n <= cfg.maxCabinets; n++) {
      const sweep = ccInfo.cands.map(cc =>
        simulateCsvPointwise(csv, effData, rate, cfg, currentCc, n, cc, hasDlb, includeAdr, includeReserve, false)
      );
      const best = pickBestCc(sweep, cfg.allowPenaltyOpt);
      allBundles.push({ best, sweep });
      if (best.roiPct > allBundles[bestCabIdx].best.roiPct) bestCabIdx = n - 1;
    }

    const bestCabinetN = bestCabIdx + 1;
    const cabChoice = rawInput?.cabinetSelect || 'auto';
    const selIdx = cabChoice === 'auto' ? bestCabIdx : clamp(Math.round(toNum(cabChoice, bestCabinetN)), 1, cfg.maxCabinets) - 1;
    const selBundle = allBundles[selIdx];

    let selSummary = selBundle.best;
    let isManualCc = false;
    if (rawInput?.manualContractKw !== null && rawInput?.manualContractKw !== undefined && rawInput?.manualContractKw !== '') {
      const found = selBundle.sweep.find(o => o.cc === Math.round(toNum(rawInput.manualContractKw, -1)));
      if (found) { selSummary = found; isManualCc = true; }
    }

    // Run detailed pass strictly for the selected (n, cc)
    const detail = simulateCsvPointwise(
      csv, effData, rate, cfg, currentCc, selSummary.n, selSummary.cc,
      hasDlb, includeAdr, includeReserve, true
    );
    const sel = detail.summary;

    const bloatedThreshold = Math.max(csv.maxLoad * 1.15, 800);
    const isBloatedContract = csv.maxLoad > 0 && currentCc > bloatedThreshold;
    const passiveCcSav = isBloatedContract
      ? (4 * rate.basicS + 8 * rate.basicNS) * (currentCc - Math.max(800, Math.ceil(csv.maxLoad / 50) * 50))
      : 0;

    return {
      sourceMode: 'csv',
      meta: {
        unitKw: cfg.unitKw, unitKwh: cfg.unitKwh, costMode: cfg.costMode,
        maxCabinets: cfg.maxCabinets, clientShare: cfg.clientShare, degPct: cfg.degPct, omPct: cfg.omPct, dodPct: cfg.dodPct, rtePct: cfg.rtePct,
        ccStart: ccInfo.startCc, ccMin: ccInfo.minCc, ccStep: ccInfo.stepKw,
        belowHvWarning: ccInfo.belowHvWarning, allowPenaltyOpt: cfg.allowPenaltyOpt, isManualCc,
        excludeOverlapStart
      },
      config: cfg,
      tariff: rate,
      demand: {
        sM: 0, nsM: 0,
        totKwh: effData.totalKwh,
        totPeakKwh: effData.totPeakKwh,
        peakPct: effData.peakPct,
        sMax: detail.monthlyStats.filter(m => m.m >= 6 && m.m <= 9).reduce((a, b) => Math.max(a, b.rawMaxKw), 0),
        nsMax: detail.monthlyStats.filter(m => m.m < 6 || m.m > 9).reduce((a, b) => Math.max(a, b.rawMaxKw), 0),
        maxKw: csv.maxLoad,
        currentCc,
        targetCc: sel.cc,
        optimalCcForSelN: selBundle.best.cc,
        hasDlb, includeAdr, includeReserve,
        baseEnergy: effData.baseEnergy,
        baseBasic, baseTotal,
        isBloatedContract, passiveCcSav,
        alerts: []
      },
      csvInfo: {
        fileName: csv.fileName,
        rowCount: csv.rowCount,
        totalDays: csv.totalDays,
        minDate: csv.minDate,
        maxDate: csv.maxDate,
        contractFromCsv: csv.contractFromCsv,
        overlapCount: csv.overlapCount,
        zeroDemandCount: csv.zeroDemandCount,
        solarNonZeroCount: csv.solarNonZeroCount,
        solarTotalKwh: csv.solarTotalKwh,
        solarMaxKw: csv.solarMaxKw,
        summerWorkdays: csv.summerWorkdays,
        nsWorkdays: csv.nsWorkdays,
        totalWorkdays: csv.totalWorkdays,
        pkMean: effData.pkMean,
        pkStd: effData.pkStd,
        pkCv: effData.pkCv
      },
      csvDetails: {
        monthlyStats: detail.monthlyStats,
        summerProfile: detail.summerProfile,
        nonsummerProfile: detail.nonsummerProfile,
        events: detail.events,
        isOverEvents: detail.isOverEvents,
        rawTopEvents: detail.rawTopEvents
      },
      bestCabinetN,
      bestCombo: { n: allBundles[bestCabIdx].best.n, cc: allBundles[bestCabIdx].best.cc, roiPct: allBundles[bestCabIdx].best.roiPct },
      selected: sel,
      cabinetRows: allBundles.map(b => b.best),
      ccSweep: selBundle.sweep,
      sensitivity: null,
      cashflow: buildCashflow(sel, cfg)
    };
  }

  // Fallback public data for direct file:// opening without HTTP server
  const FALLBACK_PUBLIC = {
    tariffs: {
      calendar: {
        summerMonths: [6, 7, 8, 9], summerWorkdays: 85, nonsummerWorkdays: 165, summerDays: 122, nonsummerDays: 243,
        workdaysByMonth: { "1": 21, "2": 15, "3": 22, "4": 22, "5": 20, "6": 21, "7": 23, "8": 21, "9": 20, "10": 22, "11": 21, "12": 22 },
        daysByMonth: { "1": 31, "2": 28, "3": 31, "4": 30, "5": 31, "6": 30, "7": 31, "8": 31, "9": 30, "10": 31, "11": 30, "12": 31 }
      },
      hvContractRules: { searchStartKw: 800, minHvContractKw: 100, stepKw: 50 },
      tariffs: {
        EV_HV_2TIER: {
          label: '高壓電動車充換電電價（95 折）', category: 'ev', tiers: 2, isReference: false,
          pkS: 11.8465, semiS: 0, offS: 2.8975, pkNS: 11.533, offNS: 2.755, basicS: 44.84, basicNS: 32.87, meterFee: 249.375,
          pkLabelS: '夏月尖峰總度數', semiLabelS: '', offLabelS: '夏月離峰總度數', pkLabelNS: '非夏月尖峰總度數', offLabelNS: '非夏月離峰總度數',
          periodHintS: '夏月尖峰 16:00–22:00', periodHintNS: '非夏月尖峰 15:00–21:00', note: '含 5% 營業稅，按低壓表定費率 95% 計收。'
        },
        EV_LV_2TIER: {
          label: '低壓電動車充換電電價（表定）', category: 'ev', tiers: 2, isReference: false,
          pkS: 12.47, semiS: 0, offS: 3.05, pkNS: 12.14, offNS: 2.90, basicS: 47.20, basicNS: 34.60, meterFee: 262.50,
          pkLabelS: '夏月尖峰總度數', semiLabelS: '', offLabelS: '夏月離峰總度數', pkLabelNS: '非夏月尖峰總度數', offLabelNS: '非夏月離峰總度數',
          periodHintS: '夏月尖峰 16:00–22:00', periodHintNS: '非夏月尖峰 15:00–21:00', note: '含 5% 營業稅，低壓表定單價。'
        },
        HV_2TIER: {
          label: '高壓二段式時間電價（參考值）', category: 'hv_general', tiers: 2, isReference: true,
          pkS: 6.75, semiS: 0, offS: 2.71, pkNS: 6.37, offNS: 2.46, basicS: 223.60, basicNS: 166.90, meterFee: 0,
          pkLabelS: '夏月尖峰總度數', semiLabelS: '', offLabelS: '夏月離峰總度數', pkLabelNS: '非夏月半尖峰總度數', offLabelNS: '非夏月離峰總度數',
          periodHintS: '夏月尖峰 09:00–24:00', periodHintNS: '非夏月半尖峰 06:00–11:00 / 14:00–24:00', note: '參考值（含 5% 營業稅），實際費率請依最新台電公告電價表核對。'
        },
        HV_3TIER: {
          label: '高壓三段式時間電價（參考值）', category: 'hv_general', tiers: 3, isReference: true,
          pkS: 9.39, semiS: 5.85, offS: 2.53, pkNS: 5.47, offNS: 2.32, basicS: 223.60, basicNS: 166.90, meterFee: 0,
          pkLabelS: '夏月尖峰總度數', semiLabelS: '夏月半尖峰度數（選填）', offLabelS: '夏月離峰總度數', pkLabelNS: '非夏月半尖峰總度數', offLabelNS: '非夏月離峰總度數',
          periodHintS: '夏月尖峰 16:00–22:00；半尖峰 09:00–16:00 / 22:00–24:00', periodHintNS: '非夏月半尖峰 06:00–11:00 / 14:00–24:00', note: '參考值（含 5% 營業稅），週六半尖峰可併入離峰欄，實際費率請依最新台電公告電價表核對。'
        }
      }
    },
    templates: {
      ev_fleet_demo: { label: '範例：電動車隊充電站（高壓電動車）', siteName: '示範場站－電動車隊充電區', tariffType: 'EV_HV_2TIER', currentContractKw: 1500, summerMonth: 7, summerPeakKwh: 26000, summerSemiKwh: 0, summerOffpeakKwh: 66000, summerMaxKw: 850, nonsummerMonth: 10, nonsummerPeakKwh: 23000, nonsummerOffpeakKwh: 61000, nonsummerMaxKw: 700, hasDlb: true, includeAdr: true, includeReserve: true },
      hv2_factory_demo: { label: '範例：一般工廠（高壓二段式）', siteName: '示範廠區－高壓二段式案場', tariffType: 'HV_2TIER', currentContractKw: 1200, summerMonth: 7, summerPeakKwh: 85000, summerSemiKwh: 0, summerOffpeakKwh: 65000, summerMaxKw: 950, nonsummerMonth: 10, nonsummerPeakKwh: 72000, nonsummerOffpeakKwh: 58000, nonsummerMaxKw: 780, hasDlb: false, includeAdr: true, includeReserve: true },
      hv3_factory_demo: { label: '範例：製造廠區（高壓三段式）', siteName: '示範廠區－高壓三段式案場', tariffType: 'HV_3TIER', currentContractKw: 1500, summerMonth: 7, summerPeakKwh: 36000, summerSemiKwh: 49000, summerOffpeakKwh: 65000, summerMaxKw: 950, nonsummerMonth: 10, nonsummerPeakKwh: 72000, nonsummerOffpeakKwh: 58000, nonsummerMaxKw: 780, hasDlb: false, includeAdr: true, includeReserve: true },
      blank: { label: '空白案場（現場手填）', siteName: '', tariffType: 'EV_HV_2TIER', currentContractKw: 1000, summerMonth: 7, summerPeakKwh: 0, summerSemiKwh: 0, summerOffpeakKwh: 0, summerMaxKw: 0, nonsummerMonth: 10, nonsummerPeakKwh: 0, nonsummerOffpeakKwh: 0, nonsummerMaxKw: 0, hasDlb: true, includeAdr: true, includeReserve: true }
    },
    defaultParams: {
      brandName: 'ZEROVA', toolTitle: '儲能投資效益與 ROI 評估工具', toolSubtitle: '通用版表後儲能 ROI 試算｜支援代表月份與 15 分鐘需量表分析',
      unitKw: 125, unitKwh: 261, costMode: 'per_kwh', costPerKwh: 10000, buildCostPerCabWan: 361, epcFixed: 5000000,
      dodPct: 100, rtePct: 91, cv: 0.20, degPct: 2.5, omPct: 3, adrPerKw: 400, resPerKw: 500,
      clientShare: 0.15, shaveFactor: 0.60, allowPenaltyOpt: false, maxCabinets: 8
    }
  };

  global.ZerovaCalc = {
    calculate,
    calculateFromCsv,
    parseDemandCsv,
    decodeCsvBuffer,
    FALLBACK_PUBLIC
  };
})(window);
