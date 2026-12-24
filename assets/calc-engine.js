/**
 * ZEROVA BESS ROI — Calculation Formula Engine (Static Edition v3)
 * ----------------------------------------------------------------
 * 所有計算公式集中維護於此獨立檔案，不寫在 index.html 內：
 *   1. 四組台電電價（高壓電動車、低壓電動車、高壓二段式、高壓三段式）
 *   2. 夏月／非夏月各擇一代表月份，依台電實際工作日數與曆日數年化
 *   3. TOU 季節分流 CV 常態截斷模型（三段式自動優先以尖峰→離峰套利，餘量再套利半尖峰）
 *   4. ADR 需量反應與表後即時備轉獨立開關計算
 *   5. 契約容量依高壓規範自 800 kW 往下掃描至 100 kW（每 50 kW 一級），支援手動調整與恢復最佳值
 *   6. 所有參數覆寫一律直接套用，無模式切換差異，確保數值一致不跳動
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
        'epcFixed', 'dodPct', 'rtePct', 'cv', 'degPct', 'omYr',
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
      dodPct: clamp(toNum(merged.dodPct, 90), 50, 100),
      rtePct: clamp(toNum(merged.rtePct, 88), 60, 98),
      cv: clamp(toNum(merged.cv, 0.20), 0.01, 0.80),
      degPct: clamp(toNum(merged.degPct, 2.5), 0, 10),
      omYr: Math.max(0, toNum(merged.omYr, 0)),
      adrPerKw: Math.max(0, toNum(merged.adrPerKw, 400)),
      resPerKw: Math.max(0, toNum(merged.resPerKw, 500)),
      clientShare: clamp(toNum(merged.clientShare, 0.15), 0, 0.80),
      shaveFactor: clamp(toNum(merged.shaveFactor, 0.60), 0.20, 1.00),
      allowPenaltyOpt: Boolean(merged.allowPenaltyOpt),
      maxCabinets: Math.round(clamp(toNum(merged.maxCabinets, 8), 2, 12))
    };
  }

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

  function calcCabinetEnergy(n, demand, rate, cfg, cal, pkMult = 1.0) {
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

    return {
      n, pNom, eNom, capAc, rte,
      disSPk, disSSemi, disNs, disTot, transferPct,
      touSav, equipCost, capex
    };
  }

  function evalCcOption(ener, demand, rate, cfg, currentCc, cc, hasDlb, includeAdr, includeReserve) {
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

    const penS = 4 * calcOverPenaltyMonthly(sShaved, cc, rate.basicS);
    const penNS = 8 * calcOverPenaltyMonthly(nsShaved, cc, rate.basicNS);
    const penaltyYr = penS + penNS;

    const basicFeeNoPen = (4 * rate.basicS + 8 * rate.basicNS) * cc + 12 * rate.meterFee;
    const basicFeeAfter = basicFeeNoPen + penaltyYr;
    const ccGrossSav = baseBasic - basicFeeNoPen;
    const ccNetSav = baseBasic - basicFeeAfter;

    const adr = includeAdr ? ener.pNom * cfg.adrPerKw : 0;
    const reserve = includeReserve ? ener.pNom * cfg.resPerKw : 0;

    const pureBtm = ener.touSav + ccNetSav;
    const totalRev = pureBtm + adr + reserve;
    const roiPct = ener.capex > 0 ? (totalRev / ener.capex) * 100 : 0;
    const paybackYr = totalRev > 0 ? ener.capex / totalRev : null;
    const clientShare = totalRev * cfg.clientShare;
    const escoShare = totalRev * (1 - cfg.clientShare);

    const overKwS = Math.max(0, sShaved - cc);
    const overKwNS = Math.max(0, nsShaved - cc);
    const maxOverKw = Math.max(overKwS, overKwNS);

    return {
      n: ener.n,
      cc,
      pNom: ener.pNom,
      eNom: ener.eNom,
      transferPct: ener.transferPct,
      touSav: ener.touSav,
      ccGrossSav,
      penaltyYr,
      ccNetSav,
      sShaved,
      nsShaved,
      maxOverKw,
      adr,
      reserve,
      pureBtm,
      totalRev,
      clientShare,
      chgFloor,
      capex: ener.capex,
      equipCost: ener.equipCost,
      epcFixed: cfg.epcFixed,
      roiPct,
      pureRoiPct: ener.capex > 0 ? (pureBtm / ener.capex) * 100 : 0,
      purePaybackYr: pureBtm > 0 ? ener.capex / pureBtm : null,
      paybackYr,
      escoShare,
      escoRoi: ener.capex > 0 ? (escoShare / ener.capex) * 100 : 0,
      escoPb: escoShare > 0 ? ener.capex / escoShare : null
    };
  }

  function pickBestCcForCabinet(ener, demand, rate, cfg, currentCc, ccCands, hasDlb, includeAdr, includeReserve) {
    const sweep = ccCands.map(cc => evalCcOption(ener, demand, rate, cfg, currentCc, cc, hasDlb, includeAdr, includeReserve));
    let best = null;
    if (!cfg.allowPenaltyOpt) {
      const zeroPen = sweep.filter(o => o.penaltyYr <= 0.01);
      if (zeroPen.length > 0) {
        best = zeroPen.reduce((a, b) => (b.roiPct > a.roiPct ? b : a));
      } else {
        best = sweep.reduce((a, b) => (b.roiPct > a.roiPct ? b : a));
      }
    } else {
      best = sweep.reduce((a, b) => (b.roiPct > a.roiPct ? b : a));
    }
    return { best, sweep };
  }

  function calculate(rawInput, rawConfig, tariffBundle) {
    const cal = tariffBundle.calendar;
    const rate = resolveTariff(rawInput?.tariffType, tariffBundle);
    const cfg = resolveConfig(rawConfig || {}, rawInput?.overrideConfig);
    const demand = annualizeTwoMonths(rawInput || {}, rate, cal);

    const currentCc = Math.max(10, toNum(rawInput?.currentContractKw, 1000));
    const hasDlb = Boolean(rawInput?.hasDlb);
    const includeAdr = rawInput?.includeAdr !== undefined
      ? Boolean(rawInput.includeAdr)
      : (rawInput?.includeAncillary !== undefined ? Boolean(rawInput.includeAncillary) : true);
    const includeReserve = rawInput?.includeReserve !== undefined
      ? Boolean(rawInput.includeReserve)
      : (rawInput?.includeAncillary !== undefined ? Boolean(rawInput.includeAncillary) : true);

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
      const ener = calcCabinetEnergy(n, demand, rate, cfg, cal, 1.0);
      const { best, sweep } = pickBestCcForCabinet(ener, demand, rate, cfg, currentCc, ccInfo.cands, hasDlb, includeAdr, includeReserve);
      allBundles.push({ ener, best, sweep });
      if (best.roiPct > allBundles[bestCabIdx].best.roiPct) {
        bestCabIdx = n - 1;
      }
    }

    const bestCabinetN = bestCabIdx + 1;
    const cabChoice = rawInput?.cabinetSelect || 'auto';
    const selIdx = cabChoice === 'auto' ? bestCabIdx : clamp(Math.round(toNum(cabChoice, bestCabinetN)), 1, cfg.maxCabinets) - 1;
    const selBundle = allBundles[selIdx];

    let selRaw = selBundle.best;
    const manualCc = rawInput?.manualContractKw;
    let isManualCc = false;
    if (manualCc !== null && manualCc !== undefined && manualCc !== '') {
      const found = selBundle.sweep.find(o => o.cc === Math.round(toNum(manualCc, -1)));
      if (found) {
        selRaw = found;
        isManualCc = true;
      }
    }

    const eLow = calcCabinetEnergy(selRaw.n, demand, rate, cfg, cal, 0.85);
    const eHigh = calcCabinetEnergy(selRaw.n, demand, rate, cfg, cal, 1.15);
    const sLow = evalCcOption(eLow, demand, rate, cfg, currentCc, selRaw.cc, hasDlb, includeAdr, includeReserve);
    const sHigh = evalCcOption(eHigh, demand, rate, cfg, currentCc, selRaw.cc, hasDlb, includeAdr, includeReserve);

    const years = 10;
    const deg = cfg.degPct / 100;
    const clientCum = [0];
    const buyCum = [-selRaw.capex];
    let pbDynamic = null;
    for (let y = 1; y <= years; y++) {
      const revY = selRaw.touSav * Math.pow(1 - deg, y - 1) + selRaw.ccNetSav + selRaw.adr + selRaw.reserve - cfg.omYr;
      clientCum.push(clientCum[y - 1] + revY * cfg.clientShare);
      const prev = buyCum[y - 1], curr = prev + revY;
      buyCum.push(curr);
      if (pbDynamic === null && prev < 0 && curr >= 0 && revY > 0) {
        pbDynamic = (y - 1) + Math.abs(prev) / revY;
      }
    }

    const bloatedThreshold = Math.max(demand.maxKw * 1.15, 800);
    const isBloatedContract = demand.maxKw > 0 && currentCc > bloatedThreshold;
    const passiveCcSav = isBloatedContract
      ? (4 * rate.basicS + 8 * rate.basicNS) * (currentCc - Math.max(800, Math.ceil(demand.maxKw / 50) * 50))
      : 0;

    return {
      meta: {
        unitKw: cfg.unitKw,
        unitKwh: cfg.unitKwh,
        costMode: cfg.costMode,
        maxCabinets: cfg.maxCabinets,
        clientShare: cfg.clientShare,
        degPct: cfg.degPct,
        ccStart: ccInfo.startCc,
        ccMin: ccInfo.minCc,
        ccStep: ccInfo.stepKw,
        belowHvWarning: ccInfo.belowHvWarning,
        allowPenaltyOpt: cfg.allowPenaltyOpt,
        isManualCc
      },
      config: cfg,
      tariff: rate,
      demand: {
        ...demand,
        currentCc,
        targetCc: selRaw.cc,
        optimalCcForSelN: selBundle.best.cc,
        hasDlb,
        includeAdr,
        includeReserve,
        baseEnergy,
        baseBasic,
        baseTotal,
        isBloatedContract,
        passiveCcSav
      },
      bestCabinetN,
      bestCombo: {
        n: allBundles[bestCabIdx].best.n,
        cc: allBundles[bestCabIdx].best.cc,
        roiPct: allBundles[bestCabIdx].best.roiPct
      },
      selected: selRaw,
      cabinetRows: allBundles.map(b => b.best),
      ccSweep: selBundle.sweep,
      sensitivity: { low: sLow, base: selRaw, high: sHigh },
      cashflow: { years, clientCum, buyCum, pbDynamic }
    };
  }

  // Fallback public data for direct file:// double-click opening without HTTP server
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
      brandName: 'ZEROVA', toolTitle: '儲能投資效益與 ROI 評估工具', toolSubtitle: '通用版表後儲能 ROI 試算｜800kW 起自動契約容量尋優',
      unitKw: 125, unitKwh: 261, costMode: 'per_kwh', costPerKwh: 10000, buildCostPerCabWan: 361, epcFixed: 5000000,
      dodPct: 90, rtePct: 88, cv: 0.20, degPct: 2.5, omYr: 0, adrPerKw: 400, resPerKw: 500,
      clientShare: 0.15, shaveFactor: 0.60, allowPenaltyOpt: false, maxCabinets: 8
    }
  };

  global.ZerovaCalc = { calculate, FALLBACK_PUBLIC };
})(window);
