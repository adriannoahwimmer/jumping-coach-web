// Joint-angle charts (uPlot, loaded as a plain script): left and right side, time 0 = takeoff,
// the flight shaded, a line at the video's current time; a click moves the video there.

const COLOURS = { left: "#3caaff", right: "#ffaa3c" };
const INK = { text: "#efefef", secondary: "#9c9c9c", grid: "#303030", axis: "#474747" };
const EVENT_NAMES = { lowest: "Lowest point", takeoff: "Takeoff", landing: "Landing" };

export function buildCharts(root, series, events, getTime, seek) {
  root.innerHTML = "";
  const charts = [];
  const t = series.t;
  const known = (v) => v !== undefined && v !== null;

  const drawEvents = (u) => {
    const ctx = u.ctx;
    const { left, top, width, height } = u.bbox;
    const x = (v) => u.valToPos(v, "x", true);
    const inside = (px) => px >= left && px <= left + width;
    ctx.save();
    if (known(events.takeoff) && known(events.landing)) {
      const a = Math.max(left, x(events.takeoff)), b = Math.min(left + width, x(events.landing));
      if (b > a) { ctx.fillStyle = "rgba(255,255,255,0.07)"; ctx.fillRect(a, top, b - a, height); }
    }
    ctx.lineWidth = Math.max(1, devicePixelRatio);
    ctx.font = `${11 * devicePixelRatio}px system-ui, sans-serif`;
    ctx.textBaseline = "top";
    for (const key of ["lowest", "takeoff", "landing"]) {
      if (!known(events[key])) continue;
      const px = x(events[key]);
      if (!inside(px)) continue;
      ctx.strokeStyle = INK.axis;
      ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, top + height); ctx.stroke();
      if (u === charts[0]?.plot || !charts.length) {
        ctx.fillStyle = INK.secondary;
        ctx.textAlign = key === "landing" ? "left" : "right";
        ctx.fillText(EVENT_NAMES[key], px + (key === "landing" ? 4 : -4) * devicePixelRatio, top + (key === "lowest" ? 15 : 2) * devicePixelRatio);
      }
    }
    const now = getTime();
    if (known(now) && inside(x(now))) {
      ctx.strokeStyle = INK.text;
      ctx.beginPath(); ctx.moveTo(x(now), top); ctx.lineTo(x(now), top + height); ctx.stroke();
    }
    ctx.restore();
  };

  for (const def of series.charts) {
    const el = document.createElement("div");
    el.className = "chart";
    el.innerHTML = `<div class="chart-head"><h3></h3><div class="legend"></div></div><div class="chart-body"></div><div class="chart-foot"></div>`;
    el.querySelector("h3").textContent = def.title;
    el.querySelector(".chart-foot").textContent = def.note + " Dashed: the side away from the camera, estimated by the model.";
    root.appendChild(el);
    const body = el.querySelector(".chart-body"), legend = el.querySelector(".legend");
    const axis = { stroke: INK.secondary, grid: { stroke: INK.grid, width: 1 }, ticks: { stroke: INK.axis, width: 1 }, font: "11px system-ui, sans-serif" };
    let plot;
    const readout = () => {
      let idx = plot.cursor.idx;
      if (!known(idx)) {
        const now = getTime();
        idx = known(now) ? t.reduce((b, v, i) => (Math.abs(v - now) < Math.abs(t[b] - now) ? i : b), 0) : null;
      }
      legend.innerHTML = def.curves.map((c) => {
        const val = known(idx) ? c.values[idx] : null;
        return `<span class="key"><span class="swatch ${c.far ? "far" : ""}" style="background:${COLOURS[c.side]}"></span>${c.label}${c.camera ? " (camera side)" : ""} <b>${known(val) ? Math.round(val) + "°" : "–"}</b></span>`;
      }).join("") + (known(idx) ? `<span class="key muted">${t[idx].toFixed(2)} s</span>` : "");
    };
    plot = new uPlot({
      width: Math.max(220, body.clientWidth), height: 160, legend: { show: false },
      cursor: { sync: { key: "jump" }, y: false, points: { size: 8 } },
      scales: { x: { time: false } },
      axes: [{ ...axis, values: (u, vals) => vals.map((v) => v.toFixed(1) + " s") },
             { ...axis, size: 48, values: (u, vals) => vals.map((v) => `${Math.round(v)}°`) }],
      series: [{}, ...def.curves.map((c) => ({ label: c.label, stroke: COLOURS[c.side], width: c.far ? 1.5 : 2,
                                               dash: c.far ? [5, 4] : undefined, points: { show: false }, spanGaps: false }))],
      hooks: { draw: [drawEvents], setCursor: [() => readout()] },
    }, [t, ...def.curves.map((c) => c.values)], body);
    plot.over.addEventListener("click", () => { if (plot.cursor.left >= 0) seek(plot.posToVal(plot.cursor.left, "x")); });
    plot.over.style.cursor = "pointer";
    charts.push({ plot, readout, body });
    readout();
  }
  const resize = new ResizeObserver(() => { for (const c of charts) c.plot.setSize({ width: Math.max(220, c.body.clientWidth), height: 160 }); });
  resize.observe(root);
  return {
    redraw() { for (const c of charts) { c.plot.redraw(false); c.readout(); } },
    destroy() { resize.disconnect(); for (const c of charts) c.plot.destroy(); },
  };
}
