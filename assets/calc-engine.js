/**
 * ZEROVA BESS ROI — Calculation Formula Engine (GitHub Pages Static Edition)
 * --------------------------------------------------------------------------
 * 所有計算公式集中維護於此獨立檔案，不寫在 index.html 內：
 *   1. 台電電價費率解析與自訂費率切換
 *   2. 全年季節彙總 / 單期工作日換算 / 12 個月簡表年化
 *   3. TOU 季節分流 CV 常態截斷模型（計入 DoD 與 RTE 往返損耗）
 *   4. CC 契約容量優化與雙契約推薦（積極 / 穩健）
 *   5. 1–N 櫃自動尋優、ESCO 分潤、10 年衰減現金流與 ±15% 敏感度分析
 *
 * 提醒：純靜態網頁部署於 GitHub Pages 時，瀏覽器仍會下載本檔；
 * 請勿在本檔寫入密碼、金鑰或公司機密底價。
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

  function resolveTariff(input, bundle) {
    const type = input.tariffType || 'EV_HV_2TIER';
    if (type === 'CUSTOM' && input.customTariff) {
      const c = input.customTariff;
      return {
        type: 'CUSTOM',
        label: '自訂費率（手動輸入）',
        pkS: Math.max(0, toNum(c.pkS, 11.85)),
        offS: Math.max(0, toNum(c.offS, 2.90)),
        pkNS: Math.max(0, toNum(c.pkNS, 11.53)),
        offNS: Math.max(0, toNum(c.offNS, 2.76)),
        basicS: Math.max(0, toNum(c.basicS, 44.84)),
        basicNS: Math.max(0, toNum(c.basicNS, 32.87)),
        meterFee: Math.max(0, toNum(c.meterFee, 249.375))
      };
    }
    const found = bundle.tariffs[type] || bundle.tariffs.EV_HV_2TIER;
    return { type, ...found };
  }

  function resolveConfig(baseCfg, overrideCfg, isInternal) {
    const merged = { ...baseCfg };
    if (isInternal && overrideCfg && typeof overrideCfg === 'object') {
      Object.keys(overrideCfg).forEach(k => {
        if (overrideCfg[k] !== undefined && Number.isFinite(Number(overrideCfg[k]))) {
          merged[k] = Number(overrideCfg[k]);
        }
      });
    }
    return {
      unitKw: Math.max(10, toNum(merged.unitKw, 125)),
      unitKwh: Math.max(10, toNum(merged.unitKwh, 261)),
      dodPct: clamp(toNum(merged.dodPct, 90), 50, 100),
      rtePct: clamp(toNum(merged.rtePct, 88), 60, 98),
      cv: clamp(toNum(merged.cv, 0.20), 0.01, 0.80),
      degPct: clamp(toNum(merged.degPct, 2.5), 0, 10),
      capexPerKwh: Math.max(0, toNum(merged.capexPerKwh, 10000)),
      epcFixed: Math.max(0, toNum(merged.epcFixed, 5000000)),
      epcPerCab: Math.max(0, toNum(merged.epcPerCab, 0)),
      omYr: Math.max(0, toNum(merged.omYr, 0)),
      adrPerKw: Math.max(0, toNum(merged.adrPerKw, 400)),
      resPerKw: Math.max(0, toNum(merged.resPerKw, 500)),
      clientShare: clamp(toNum(merged.clientShare, 0.15), 0, 0.8),
      maxCabinets: Math.round(clamp(toNum(merged.maxCabinets, 8), 2, 16))
    };
  }

  function annualizeDemand(input, cal) {
    const mode = input.inputMode || 'seasonal';
    const growth = clamp(toNum(input.growthPct, 100), 50, 300) / 100;
    const sMonths = cal.summerMonths;
    const sWdTot = cal.summerWorkdays;
    const nsWdTot = cal.nonsummerWorkdays;
    const sDaysTot = cal.summerDays;
    const nsDaysTot = cal.nonsummerDays;
    const wdMap = cal.workdaysByMonth;
    const dMap = cal.daysByMonth;

    let sPk = 0, sOff = 0, nsPk = 0, nsOff = 0, sMax = 0, nsMax = 0;
    let credText = 'Lv.2 帳單級估算', credLevel = 'info', alertType = '', alertText = '', monthlySummary = '';

    if (mode === 'seasonal') {
      const sm = clamp(Math.round(toNum(input.summerMonths, 4)), 0, 4);
      const nsm = clamp(Math.round(toNum(input.nonsummerMonths, 8)), 0, 8);
      const rawSPk = Math.max(0, toNum(input.summerPeakKwh, 0));
      const rawSOff = Math.max(0, toNum(input.summerOffpeakKwh, 0));
      const rawNsPk = Math.max(0, toNum(input.nonsummerPeakKwh, 0));
      const rawNsOff = Math.max(0, toNum(input.nonsummerOffpeakKwh, 0));
      sMax = Math.max(0, toNum(input.summerMaxKw, 0));
      nsMax = Math.max(0, toNum(input.nonsummerMaxKw, 0));

      if (sm > 0 && nsm > 0) {
        sPk = rawSPk * (4 / sm);
        sOff = rawSOff * (4 / sm);
        nsPk = rawNsPk * (8 / nsm);
        nsOff = rawNsOff * (8 / nsm);
        if (sm === 4 && nsm === 8) credText = 'Lv.2 帳單級估算（12 個月完整）';
        else {
          credText = `Lv.2 帳單級估算（${sm + nsm} 個月年化）`;
          credLevel = 'warn'; alertType = 'warn';
          alertText = `資料未滿 12 個月（夏月 ${sm} 月 / 非夏月 ${nsm} 月），系統已等比例年化推算。`;
        }
      } else if (sm > 0) {
        sPk = rawSPk * (4 / sm); sOff = rawSOff * (4 / sm);
        nsPk = (sPk / sWdTot) * nsWdTot; nsOff = (sOff / sDaysTot) * nsDaysTot;
        nsMax = sMax; credText = 'Lv.1 單季推估（僅夏月帳單）'; credLevel = 'warn'; alertType = 'warn';
        alertText = '僅填入夏月資料，非夏月度數已依工作日比例推估；建議補齊至少 1 期非夏月帳單。';
      } else if (nsm > 0) {
        nsPk = rawNsPk * (8 / nsm); nsOff = rawNsOff * (8 / nsm);
        sPk = (nsPk / nsWdTot) * sWdTot; sOff = (nsOff / nsDaysTot) * sDaysTot;
        sMax = nsMax; credText = 'Lv.1 單季推估（僅非夏月帳單）'; credLevel = 'warn'; alertType = 'warn';
        alertText = '僅填入非夏月資料，夏月度數已依工作日比例推估；建議補齊夏月帳單確認峰值。';
      } else {
        credText = '待填入用電資料'; credLevel = 'warn';
      }
    } else if (mode === 'single') {
      const m = clamp(Math.round(toNum(input.singleMonth, 7)), 1, 12);
      const pk = Math.max(0, toNum(input.singlePeakKwh, 0));
      const off = Math.max(0, toNum(input.singleOffpeakKwh, 0));
      const mx = Math.max(0, toNum(input.singleMaxKw, 0));
      const wd = toNum(wdMap[String(m)], 21);
      const dm = toNum(dMap[String(m)], 30);
      sPk = (pk / wd) * sWdTot; nsPk = (pk / wd) * nsWdTot;
      sOff = (off / dm) * sDaysTot; nsOff = (off / dm) * nsDaysTot;
      sMax = mx; nsMax = mx;
      credText = `Lv.1 單期推估（${m} 月帳單・${wd} 工作日）`; credLevel = 'warn';
      if (m === 2) {
        alertType = 'danger';
        alertText = `注意：2 月適逢農曆春節，當月僅 ${wd} 個工作日，用電與需量偏差較大；建議改用其他月份或補齊多期帳單。`;
      } else if (m === 9 || m === 10) {
        alertType = 'warn';
        alertText = `提醒：${m} 月若逢營運旺季或設備擴充期，單月年化可能偏高，建議搭配淡季月份交叉檢核。`;
      } else {
        alertType = 'info';
        alertText = `已依 ${m} 月台電約 ${wd} 個工作日換算全年 ${sWdTot + nsWdTot} 個工作日。`;
      }
    } else {
      const rows = Array.isArray(input.monthly) ? input.monthly : [];
      let sumSPk = 0, sumSOff = 0, sumSWd = 0, sumSD = 0, cntS = 0;
      let sumNsPk = 0, sumNsOff = 0, sumNsWd = 0, sumNsD = 0, cntNS = 0;
      rows.forEach(r => {
        const m = Math.round(toNum(r.m, 0));
        if (m < 1 || m > 12) return;
        const hasData = r.pk !== '' && r.off !== '' && r.pk !== null && r.off !== null &&
          (toNum(r.pk, 0) > 0 || toNum(r.off, 0) > 0);
        if (!hasData) return;
        if (sMonths.includes(m)) {
          sumSPk += Math.max(0, toNum(r.pk, 0)); sumSOff += Math.max(0, toNum(r.off, 0));
          sumSWd += toNum(wdMap[String(m)], 21); sumSD += toNum(dMap[String(m)], 30);
          sMax = Math.max(sMax, Math.max(0, toNum(r.max, 0))); cntS++;
        } else {
          sumNsPk += Math.max(0, toNum(r.pk, 0)); sumNsOff += Math.max(0, toNum(r.off, 0));
          sumNsWd += toNum(wdMap[String(m)], 21); sumNsD += toNum(dMap[String(m)], 30);
          nsMax = Math.max(nsMax, Math.max(0, toNum(r.max, 0))); cntNS++;
        }
      });
      if (cntS > 0 && cntNS > 0) {
        sPk = sumSWd > 0 ? sumSPk * (sWdTot / sumSWd) : 0;
        sOff = sumSD > 0 ? sumSOff * (sDaysTot / sumSD) : 0;
        nsPk = sumNsWd > 0 ? sumNsPk * (nsWdTot / sumNsWd) : 0;
        nsOff = sumNsD > 0 ? sumNsOff * (nsDaysTot / sumNsD) : 0;
        credText = (cntS + cntNS === 12) ? 'Lv.2 帳單級估算（12 月簡表完整）' : `Lv.2 帳單級估算（已填 ${cntS + cntNS} / 12 月）`;
        credLevel = (cntS + cntNS === 12) ? 'info' : 'warn';
      } else if (cntS > 0) {
        sPk = sumSWd > 0 ? sumSPk * (sWdTot / sumSWd) : 0;
        sOff = sumSD > 0 ? sumSOff * (sDaysTot / sumSD) : 0;
        nsPk = (sPk / sWdTot) * nsWdTot; nsOff = (sOff / sDaysTot) * nsDaysTot;
        nsMax = sMax; credText = `Lv.1 單季推估（${cntS} 個夏月）`; credLevel = 'warn';
      } else if (cntNS > 0) {
        nsPk = sumNsWd > 0 ? sumNsPk * (nsWdTot / sumNsWd) : 0;
        nsOff = sumNsD > 0 ? sumNsOff * (nsDaysTot / sumNsD) : 0;
        sPk = (nsPk / nsWdTot) * sWdTot; sOff = (nsOff / nsDaysTot) * sDaysTot;
        sMax = nsMax; credText = `Lv.1 單季推估（${cntNS} 個非夏月）`; credLevel = 'warn';
      } else {
        credText = '待填入月度資料'; credLevel = 'warn';
      }
      monthlySummary = `已填 ${cntS + cntNS} 個月（夏月 ${cntS} / 非夏月 ${cntNS}）｜年化尖峰 ${Math.round((sPk + nsPk) * growth).toLocaleString('zh-TW')} 度｜離峰 ${Math.round((sOff + nsOff) * growth).toLocaleString('zh-TW')} 度`;
    }

    return {
      sPk: sPk * growth, sOff: sOff * growth, nsPk: nsPk * growth, nsOff: nsOff * growth,
      sMax: sMax * Math.sqrt(growth), nsMax: nsMax * Math.sqrt(growth),
      maxKw: Math.max(sMax, nsMax) * Math.sqrt(growth),
      credText, credLevel, alertType, alertText, monthlySummary
    };
  }

  function evalCab(n, data, rate, cfg, cal, currentCc, targetCc, includeAncillary, pkMult = 1.0) {
    const pNom = n * cfg.unitKw;
    const eNom = n * cfg.unitKwh;
    const capAc = eNom * (cfg.dodPct / 100) * Math.sqrt(cfg.rtePct / 100);
    const rte = cfg.rtePct / 100;
    const sPk = data.sPk * pkMult, nsPk = data.nsPk * pkMult;
    const totPk = sPk + nsPk;
    const disS = expectedCapped(capAc, sPk / cal.summerWorkdays, cfg.cv) * cal.summerWorkdays;
    const disNS = expectedCapped(capAc, nsPk / cal.nonsummerWorkdays, cfg.cv) * cal.nonsummerWorkdays;
    const disTot = disS + disNS;
    const transferPct = totPk > 0 ? (disTot / totPk) * 100 : 0;
    const touSav = Math.max(0, disS * (rate.pkS - rate.offS / rte) + disNS * (rate.pkNS - rate.offNS / rte));
    const ccSav = (4 * rate.basicS + 8 * rate.basicNS) * (currentCc - targetCc);
    const adr = includeAncillary ? pNom * cfg.adrPerKw : 0;
    const reserve = includeAncillary ? pNom * cfg.resPerKw : 0;
    const pureBtm = touSav + ccSav;
    const totalRev = pureBtm + adr + reserve;
    const capex = eNom * cfg.capexPerKwh + cfg.epcFixed + n * cfg.epcPerCab;
    const roiPct = capex > 0 ? (totalRev / capex) * 100 : 0;
    const paybackYr = totalRev > 0 ? capex / totalRev : null;
    const clientShare = totalRev * cfg.clientShare;
    const escoShare = totalRev * (1 - cfg.clientShare);
    return {
      n, pNom, eNom, transferPct, touSav, ccSav, adr, reserve, pureBtm, totalRev, clientShare,
      _internal: {
        capex, epcTotal: cfg.epcFixed + n * cfg.epcPerCab, bessCost: eNom * cfg.capexPerKwh,
        roiPct, pureRoiPct: capex > 0 ? (pureBtm / capex) * 100 : 0,
        purePaybackYr: pureBtm > 0 ? capex / pureBtm : null,
        paybackYr, escoShare,
        escoRoi: capex > 0 ? (escoShare / capex) * 100 : 0,
        escoPb: escoShare > 0 ? capex / escoShare : null
      }
    };
  }

  function sanitize(row, isInternal) {
    const out = {
      n: row.n, pNom: row.pNom, eNom: row.eNom, transferPct: row.transferPct,
      touSav: row.touSav, ccSav: row.ccSav, adr: row.adr, reserve: row.reserve,
      pureBtm: row.pureBtm, totalRev: row.totalRev, clientShare: row.clientShare
    };
    return isInternal ? { ...out, ...row._internal } : out;
  }

  function calculate(rawInput, rawConfig, tariffBundle, options = {}) {
    const isInternal = Boolean(options.isInternal);
    const cal = tariffBundle.calendar;
    const rate = resolveTariff(rawInput || {}, tariffBundle);
    const cfg = resolveConfig(rawConfig || {}, rawInput?.overrideConfig, isInternal);
    const data = annualizeDemand(rawInput || {}, cal);

    const currentCc = Math.max(0, toNum(rawInput?.currentContractKw, 1000));
    const targetCc = clamp(toNum(rawInput?.targetContractKw, 600), 0, currentCc);
    const hasDlb = Boolean(rawInput?.hasDlb);
    const includeAncillary = Boolean(rawInput?.includeAncillary);
    const overFeeYr = Math.max(0, toNum(rawInput?.overContractFeeYr, 0));

    const baseEnergy = data.sPk * rate.pkS + data.sOff * rate.offS + data.nsPk * rate.pkNS + data.nsOff * rate.offNS;
    const baseBasic = (4 * rate.basicS + 8 * rate.basicNS) * currentCc + 12 * rate.meterFee;
    const baseTotal = baseEnergy + baseBasic + overFeeYr;
    const totKwh = data.sPk + data.sOff + data.nsPk + data.nsOff;
    const totPeakKwh = data.sPk + data.nsPk;
    const peakPct = totKwh > 0 ? (totPeakKwh / totKwh) * 100 : 0;

    const rawRows = [];
    let bestRaw = null;
    for (let n = 1; n <= cfg.maxCabinets; n++) {
      const r = evalCab(n, data, rate, cfg, cal, currentCc, targetCc, includeAncillary, 1.0);
      rawRows.push(r);
      if (!bestRaw || r._internal.roiPct > bestRaw._internal.roiPct) bestRaw = r;
    }
    const cabChoice = rawInput?.cabinetSelect || 'auto';
    const selIdx = cabChoice === 'auto' ? bestRaw.n - 1 : clamp(Math.round(toNum(cabChoice, bestRaw.n)), 1, cfg.maxCabinets) - 1;
    const selRaw = rawRows[selIdx];

    const maxD = data.maxKw > 0 ? data.maxKw : currentCc * 0.5;
    const aggCc = Math.min(currentCc, maxD <= 1050 ? 600 : Math.max(600, Math.floor((maxD - 0.55 * selRaw.pNom) / 50) * 50));
    const conCc = Math.min(currentCc, maxD <= 1100 ? Math.max(aggCc + 200, 800) : Math.max(aggCc + 100, Math.ceil((maxD - 0.35 * selRaw.pNom) / 50) * 50));
    const aggRaw = evalCab(selRaw.n, data, rate, cfg, cal, currentCc, aggCc, includeAncillary, 1.0);
    const conRaw = evalCab(selRaw.n, data, rate, cfg, cal, currentCc, conCc, includeAncillary, 1.0);
    const sLow = evalCab(selRaw.n, data, rate, cfg, cal, currentCc, targetCc, includeAncillary, 0.85);
    const sHigh = evalCab(selRaw.n, data, rate, cfg, cal, currentCc, targetCc, includeAncillary, 1.15);

    const years = 10, deg = cfg.degPct / 100;
    const clientCum = [0];
    const buyCum = isInternal ? [-selRaw._internal.capex] : null;
    let pbDynamic = null;
    for (let y = 1; y <= years; y++) {
      const revY = selRaw.touSav * Math.pow(1 - deg, y - 1) + selRaw.ccSav + selRaw.adr + selRaw.reserve - cfg.omYr;
      clientCum.push(clientCum[y - 1] + revY * cfg.clientShare);
      if (isInternal) {
        const prev = buyCum[y - 1], curr = prev + revY;
        buyCum.push(curr);
        if (pbDynamic === null && prev < 0 && curr >= 0 && revY > 0) pbDynamic = (y - 1) + Math.abs(prev) / revY;
      }
    }

    let billCheck = null;
    if (rawInput?.actualBillNtd !== '' && rawInput?.actualBillNtd !== null && rawInput?.actualBillNtd !== undefined) {
      const actual = toNum(rawInput.actualBillNtd, 0);
      if (actual > 0) billCheck = { actual, calculated: baseTotal, diffPct: ((baseTotal - actual) / actual) * 100 };
    }

    return {
      meta: {
        isInternal, modeLabel: options.modeLabel || 'STATIC_PAGES',
        unitKw: cfg.unitKw, unitKwh: cfg.unitKwh, maxCabinets: cfg.maxCabinets,
        clientShare: cfg.clientShare, degPct: cfg.degPct
      },
      tariff: rate,
      demand: {
        ...data, totKwh, totPeakKwh, peakPct, currentCc, targetCc,
        hasDlb, includeAncillary, overFeeYr, baseEnergy, baseBasic, baseTotal
      },
      billCheck,
      bestCabinetN: bestRaw.n,
      selected: sanitize(selRaw, isInternal),
      cabinetRows: rawRows.map(r => sanitize(r, isInternal)),
      dualContract: { aggCc, conCc, agg: sanitize(aggRaw, isInternal), con: sanitize(conRaw, isInternal) },
      sensitivity: { low: sanitize(sLow, isInternal), base: sanitize(selRaw, isInternal), high: sanitize(sHigh, isInternal) },
      cashflow: { years, clientCum, ...(isInternal ? { buyCum, pbDynamic } : {}) },
      ...(isInternal ? { internalConfig: cfg } : {})
    };
  }

  // Fallback public data when opened directly via file:// without a local HTTP server
  const FALLBACK_PUBLIC = {
    
    tariffs: {
      calendar: {
        summerMonths: [6, 7, 8, 9], summerWorkdays: 85, nonsummerWorkdays: 165, summerDays: 122, nonsummerDays: 243,
        workdaysByMonth: { "1": 21, "2": 15, "3": 22, "4": 22, "5": 20, "6": 21, "7": 23, "8": 21, "9": 20, "10": 22, "11": 21, "12": 22 },
        daysByMonth: { "1": 31, "2": 28, "3": 31, "4": 30, "5": 31, "6": 30, "7": 31, "8": 31, "9": 30, "10": 31, "11": 30, "12": 31 }
      },
      tariffs: {
        EV_HV_2TIER: { label: '高壓電動車充換電電價（低壓 95 折）', pkS: 11.8465, offS: 2.8975, pkNS: 11.533, offNS: 2.755, basicS: 44.84, basicNS: 32.87, meterFee: 249.375 },
        EV_LV_2TIER: { label: '低壓電動車充換電電價（表定 100%）', pkS: 12.47, offS: 3.05, pkNS: 12.14, offNS: 2.90, basicS: 47.20, basicNS: 34.60, meterFee: 262.50 }
      }
    },
    templates: {
      fleet_demo: {
        label: '範例：大型電動車隊場站', siteName: '示範企業－電動車隊充電站', clientContact: '', salesOwner: '', quoteNo: '', notes: '',
        tariffType: 'EV_HV_2TIER', currentContractKw: 1500, summerMonths: 4, nonsummerMonths: 8,
        summerPeakKwh: 98000, summerOffpeakKwh: 262000, summerMaxKw: 850,
        nonsummerPeakKwh: 172000, nonsummerOffpeakKwh: 468000, nonsummerMaxKw: 700,
        hasDlb: true, includeAncillary: true, targetContractKw: 600, cabinetSelect: 'auto',
        chargerCount: 8, chargerRatedKw: 240, transformerKva: 2000, overContractFeeYr: 0, growthPct: 100, actualBillNtd: '',
        singleMonth: 7, singlePeakKwh: 25000, singleOffpeakKwh: 66000, singleMaxKw: 850,
        monthly: [
          { m: 1, pk: 21000, off: 57000, max: 610 }, { m: 2, pk: 16000, off: 52000, max: 580 },
          { m: 3, pk: 22500, off: 59000, max: 620 }, { m: 4, pk: 22500, off: 59000, max: 640 },
          { m: 5, pk: 21500, off: 60000, max: 680 }, { m: 6, pk: 24000, off: 64000, max: 760 },
          { m: 7, pk: 26000, off: 66000, max: 850 }, { m: 8, pk: 24500, off: 66000, max: 820 },
          { m: 9, pk: 23500, off: 66000, max: 740 }, { m: 10, pk: 23000, off: 61000, max: 700 },
          { m: 11, pk: 22500, off: 60000, max: 660 }, { m: 12, pk: 23000, off: 60000, max: 650 }
        ]
      },
      hub_demo: {
        label: '範例：商用快充樞紐站', siteName: '示範企業－商用快充樞紐站', clientContact: '', salesOwner: '', quoteNo: '', notes: '',
        tariffType: 'EV_HV_2TIER', currentContractKw: 1200, summerMonths: 4, nonsummerMonths: 8,
        summerPeakKwh: 62000, summerOffpeakKwh: 158000, summerMaxKw: 680,
        nonsummerPeakKwh: 110000, nonsummerOffpeakKwh: 290000, nonsummerMaxKw: 590,
        hasDlb: true, includeAncillary: true, targetContractKw: 600, cabinetSelect: 'auto',
        chargerCount: 6, chargerRatedKw: 180, transformerKva: 1500, overContractFeeYr: 0, growthPct: 100, actualBillNtd: '',
        singleMonth: 7, singlePeakKwh: 16000, singleOffpeakKwh: 40000, singleMaxKw: 680,
        monthly: [
          { m: 1, pk: 13500, off: 36000, max: 520 }, { m: 2, pk: 10500, off: 33000, max: 490 },
          { m: 3, pk: 14500, off: 36500, max: 540 }, { m: 4, pk: 14500, off: 36500, max: 550 },
          { m: 5, pk: 14000, off: 37000, max: 590 }, { m: 6, pk: 15000, off: 39000, max: 630 },
          { m: 7, pk: 16500, off: 40000, max: 680 }, { m: 8, pk: 15500, off: 40000, max: 660 },
          { m: 9, pk: 15000, off: 39000, max: 610 }, { m: 10, pk: 14500, off: 37000, max: 570 },
          { m: 11, pk: 14000, off: 37000, max: 550 }, { m: 12, pk: 14500, off: 37000, max: 540 }
        ]
      },
      blank: {
        label: '空白案場（現場手填）', siteName: '', clientContact: '', salesOwner: '', quoteNo: '', notes: '',
        tariffType: 'EV_HV_2TIER', currentContractKw: 1000, summerMonths: 4, nonsummerMonths: 8,
        summerPeakKwh: 0, summerOffpeakKwh: 0, summerMaxKw: 0, nonsummerPeakKwh: 0, nonsummerOffpeakKwh: 0, nonsummerMaxKw: 0,
        hasDlb: true, includeAncillary: true, targetContractKw: 600, cabinetSelect: 'auto',
        chargerCount: 0, chargerRatedKw: 240, transformerKva: 0, overContractFeeYr: 0, growthPct: 100, actualBillNtd: '',
        singleMonth: 7, singlePeakKwh: 0, singleOffpeakKwh: 0, singleMaxKw: 0,
        monthly: Array.from({ length: 12 }, (_, idx) => ({ m: idx + 1, pk: '', off: '', max: '' }))
      }
    },
    defaultParams: {
      brandName: 'ZEROVA', toolTitle: '儲能投資效益與 ROI 評估工具', toolSubtitle: '表後儲能與 ESCO 分潤評估｜通用版試算',
      unitKw: 125, unitKwh: 261, dodPct: 90, rtePct: 88, cv: 0.20, degPct: 2.5,
      capexPerKwh: 10000, epcFixed: 5000000, epcPerCab: 0, omYr: 0,
      adrPerKw: 400, resPerKw: 500, clientShare: 0.15, maxCabinets: 8
    }
  };

  global.ZerovaCalc = { calculate, FALLBACK_PUBLIC };
})(window);
