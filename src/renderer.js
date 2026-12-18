// Minimalist Mini Metro-inspired HTML5 Canvas renderer for SPOR

import { MAP_WIDTH, MAP_HEIGHT, WATER_POLYGONS, RIVER_PATH } from './data.js';
import { samplePolyline } from './simulation.js';

const THEMES = {
  light: {
    bg: '#F6F4EE',
    water: '#DCE8EF',
    river: '#DCE8EF',
    grid: 'rgba(27,34,42,0.035)',
    stationFill: '#FFFFFF',
    stationStroke: '#1B222A',
    lockedStation: 'rgba(27,34,42,0.18)',
    label: '#1B222A',
    labelMuted: '#636D79',
    passenger: '#1B222A',
    vehicleStroke: '#FFFFFF',
    busDashedOutline: '#1B222A',
    busDashedFill: '#F59E0B',
    alertBg: '#DC2626',
    alertPulse: 'rgba(220,38,38,0.22)',
    crowdingRing: '#DC2626',
  },
  dark: {
    bg: '#131820',
    water: '#1A2636',
    river: '#1A2636',
    grid: 'rgba(241,245,249,0.035)',
    stationFill: '#1C232E',
    stationStroke: '#F1F5F9',
    lockedStation: 'rgba(241,245,249,0.18)',
    label: '#F1F5F9',
    labelMuted: '#94A3B8',
    passenger: '#E2E8F0',
    vehicleStroke: '#0F172A',
    busDashedOutline: '#0B0F15',
    busDashedFill: '#FBBF24',
    alertBg: '#EF4444',
    alertPulse: 'rgba(239,68,68,0.28)',
    crowdingRing: '#F87171',
  },
};

export class MapRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.themeName = 'light';
    this.transform = { scale: 1, offsetX: 0, offsetY: 0, width: 320, height: 480 };
    this.selectedIncidentId = null;
    this.selectedStationId = null;
    this.particles = this._initParticles(38);
    this.animTime = 0;
  }

  _initParticles(count) {
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push({
        x: Math.random() * MAP_WIDTH,
        y: Math.random() * MAP_HEIGHT,
        speed: 0.6 + Math.random() * 0.9,
        size: 3 + Math.random() * 4,
        phase: Math.random() * Math.PI * 2,
      });
    }
    return arr;
  }

  setTheme(name) {
    this.themeName = name === 'dark' ? 'dark' : 'light';
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));

    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }

    const padX = 16;
    const padTop = 36;
    const padBottom = 18;
    const availW = Math.max(1, w - padX * 2);
    const availH = Math.max(1, h - padTop - padBottom);
    const scale = Math.min(availW / MAP_WIDTH, availH / MAP_HEIGHT);
    const offsetX = (w - MAP_WIDTH * scale) * 0.5;
    const offsetY = padTop + (availH - MAP_HEIGHT * scale) * 0.5;

    this.transform = { scale, offsetX, offsetY, width: w, height: h, dpr };
  }

  screenToMap(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.transform.offsetX) / this.transform.scale,
      y: (sy - this.transform.offsetY) / this.transform.scale,
    };
  }

  // Hit-test incidents first, then unlocked stations
  hitTest(sim, clientX, clientY) {
    const pt = this.screenToMap(clientX, clientY);

    for (const inc of sim.incidents) {
      if (Math.hypot(pt.x - inc.x, pt.y - inc.y) <= 58) {
        return { type: 'incident', id: inc.id };
      }
    }

    for (const st of Object.values(sim.stations)) {
      if (!st.unlocked) continue;
      if (Math.hypot(pt.x - st.x, pt.y - st.y) <= 52) {
        return { type: 'station', id: st.id };
      }
    }

    return null;
  }

  render(sim, dtSeconds = 0.016) {
    this.animTime += dtSeconds;
    this.resize();
    const { ctx } = this;
    const { dpr, width, height, scale, offsetX, offsetY } = this.transform;
    const theme = THEMES[this.themeName];

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Background paper
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, width, height);

    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    // 2. Subtle architectural dot grid
    this._drawGrid(ctx, theme);

    // 3. Fjord & River
    this._drawGeography(ctx, theme);

    // 4. Transit Lines (rounded octilinear tracks)
    this._drawLines(ctx, sim);

    // 5. Buss-for-tog curved dashed bypasses & shuttles
    this._drawBussForTog(ctx, sim, theme);

    // 6. Moving Vehicles
    this._drawVehicles(ctx, sim, theme);

    // 7. Stations + Crowding rings + Queued Passengers + Labels
    this._drawStations(ctx, sim, theme);

    // 8. Pulsing Incident Markers
    this._drawIncidents(ctx, sim, theme);

    // 9. Subtle Seasonal Weather Overlay
    this._drawWeatherParticles(ctx, sim, dtSeconds);

    ctx.restore();
  }

  _drawGrid(ctx, theme) {
    ctx.fillStyle = theme.grid;
    const step = 70;
    for (let x = 40; x < MAP_WIDTH; x += step) {
      for (let y = 40; y < MAP_HEIGHT; y += step) {
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
    }
  }

  _drawGeography(ctx, theme) {
    ctx.save();
    // Fjord polygon
    ctx.fillStyle = theme.water;
    for (const poly of WATER_POLYGONS) {
      ctx.beginPath();
      ctx.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < poly.length; i++) {
        const prev = poly[i - 1];
        const curr = poly[i];
        const midX = (prev[0] + curr[0]) * 0.5;
        const midY = (prev[1] + curr[1]) * 0.5;
        ctx.quadraticCurveTo(prev[0], prev[1], midX, midY);
      }
      ctx.lineTo(poly[poly.length - 1][0], poly[poly.length - 1][1]);
      ctx.closePath();
      ctx.fill();
    }

    // Smooth Nordic river curving down into the fjord
    ctx.strokeStyle = theme.river;
    ctx.lineWidth = 52;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(RIVER_PATH[0][0], RIVER_PATH[0][1]);
    for (let i = 1; i < RIVER_PATH.length - 1; i++) {
      const xc = (RIVER_PATH[i][0] + RIVER_PATH[i + 1][0]) * 0.5;
      const yc = (RIVER_PATH[i][1] + RIVER_PATH[i + 1][1]) * 0.5;
      ctx.quadraticCurveTo(RIVER_PATH[i][0], RIVER_PATH[i][1], xc, yc);
    }
    const last = RIVER_PATH[RIVER_PATH.length - 1];
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
    ctx.restore();
  }

  _drawLines(ctx, sim) {
    const order = ['B1', 'M1', 'L2', 'L1'];
    for (const id of order) {
      const line = sim.lines[id];
      const geom = sim.geometries[id];
      if (!line || !line.unlocked || !geom || geom.points.length < 2) continue;

      const hasIncident = sim.incidents.some((i) => i.lineId === id);

      ctx.save();
      ctx.strokeStyle = line.color;
      ctx.lineWidth = line.doubleTrack ? 18 : 13;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = hasIncident ? 0.85 : 0.96;

      this._traceRoundedPolyline(ctx, geom.points, 24);
      ctx.stroke();

      // Subtle inner rail/double-track pinstripe to visually reward Dobbeltspor upgrades!
      if (line.doubleTrack) {
        ctx.strokeStyle = this.themeName === 'dark' ? 'rgba(19,24,32,0.45)' : 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 2.6;
        this._traceRoundedPolyline(ctx, geom.points, 24);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _traceRoundedPolyline(ctx, pts, radius) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      ctx.arcTo(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, radius);
    }
    ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
  }

  _computeShuttleCurve(stA, stB) {
    const mx = (stA.x + stB.x) * 0.5;
    const my = (stA.y + stB.y) * 0.5;
    const dx = stB.x - stA.x;
    const dy = stB.y - stA.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    // Perpendicular curve bow
    const nx = -dy / len;
    const ny = dx / len;
    const bow = 88;
    return {
      ax: stA.x,
      ay: stA.y,
      cx: mx + nx * bow,
      cy: my + ny * bow,
      bx: stB.x,
      by: stB.y,
    };
  }

  _sampleQuadBezier(c, t) {
    const u = 1 - t;
    const x = u * u * c.ax + 2 * u * t * c.cx + t * t * c.bx;
    const y = u * u * c.ay + 2 * u * t * c.cy + t * t * c.by;
    const dx = 2 * u * (c.cx - c.ax) + 2 * t * (c.bx - c.cx);
    const dy = 2 * u * (c.cy - c.ay) + 2 * t * (c.by - c.cy);
    return { x, y, angle: Math.atan2(dy, dx) };
  }

  _drawBussForTog(ctx, sim, theme) {
    const activeBusIncidents = sim.incidents.filter((i) => i.busForTrainActive);
    for (const inc of activeBusIncidents) {
      const stA = sim.stations[inc.fromStationId];
      const stB = sim.stations[inc.toStationId];
      if (!stA || !stB) continue;
      const curve = this._computeShuttleCurve(stA, stB);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.setLineDash([16, 12]);
      ctx.lineDashOffset = -this.animTime * 28;

      ctx.strokeStyle = theme.busDashedOutline;
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.moveTo(curve.ax, curve.ay);
      ctx.quadraticCurveTo(curve.cx, curve.cy, curve.bx, curve.by);
      ctx.stroke();

      ctx.strokeStyle = theme.busDashedFill;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(curve.ax, curve.ay);
      ctx.quadraticCurveTo(curve.cx, curve.cy, curve.bx, curve.by);
      ctx.stroke();
      ctx.restore();
    }

    // Draw moving shuttle bus icons
    for (const sh of sim.shuttles) {
      const stA = sim.stations[sh.fromStationId];
      const stB = sim.stations[sh.toStationId];
      if (!stA || !stB) continue;
      const curve = this._computeShuttleCurve(stA, stB);
      const pos = this._sampleQuadBezier(curve, sh.t);
      const angle = sh.dir > 0 ? pos.angle : pos.angle + Math.PI;

      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(angle);
      ctx.fillStyle = theme.busDashedFill;
      ctx.strokeStyle = theme.busDashedOutline;
      ctx.lineWidth = 3.2;
      this._roundRect(ctx, -18, -10, 36, 20, 6);
      ctx.fill();
      ctx.stroke();

      // Passenger dots inside shuttle
      ctx.fillStyle = theme.busDashedOutline;
      const count = Math.min(3, sh.passengers.length);
      for (let i = 0; i < count; i++) {
        ctx.beginPath();
        ctx.arc(-8 + i * 8, 0, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  _drawVehicles(ctx, sim, theme) {
    for (const v of sim.vehicles) {
      const line = sim.lines[v.lineId];
      const geom = sim.geometries[v.lineId];
      if (!line || !geom || geom.totalLength <= 0) continue;

      const pos = samplePolyline(geom, v.distance);
      const angle = v.direction >= 0 ? pos.angle : pos.angle + Math.PI;
      const len = line.mode === 'bus' ? 40 : 54;
      const thick = line.mode === 'bus' ? 20 : 24;

      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(angle);

      // Subtle shadow
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      this._roundRect(ctx, -len / 2 + 2, -thick / 2 + 3, len, thick, 7);
      ctx.fill();

      // Body
      ctx.fillStyle = line.color;
      ctx.strokeStyle = v.delayed ? '#FBBF24' : theme.vehicleStroke;
      ctx.lineWidth = v.delayed ? 3.8 : 3;
      this._roundRect(ctx, -len / 2, -thick / 2, len, thick, 7);
      ctx.fill();
      ctx.stroke();

      // Passenger fill dots inside carriage
      const cap = sim.getVehicleCapacity(line);
      const maxDots = line.mode === 'bus' ? 4 : 5;
      const filledDots = Math.round((v.passengers.length / Math.max(1, cap)) * maxDots);
      const spacing = (len - 16) / Math.max(1, maxDots - 1);
      for (let d = 0; d < maxDots; d++) {
        ctx.fillStyle = d < filledDots ? '#FFFFFF' : 'rgba(255,255,255,0.28)';
        ctx.beginPath();
        ctx.arc(-len / 2 + 8 + d * spacing, 0, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  _drawStations(ctx, sim, theme) {
    for (const st of Object.values(sim.stations)) {
      if (!st.unlocked) {
        // Subtle ghost dot for upcoming city growth stations
        ctx.save();
        ctx.strokeStyle = theme.lockedStation;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.arc(st.x, st.y, 13, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      const isSelected = this.selectedStationId === st.id;
      const r = st.hub ? 27 : 21;

      ctx.save();
      // Iconic Mini Metro radial crowding ring
      if (st.crowding > 0.04) {
        const ringR = r + 14;
        ctx.strokeStyle = 'rgba(220,38,38,0.18)';
        ctx.lineWidth = 6.5;
        ctx.beginPath();
        ctx.arc(st.x, st.y, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = theme.crowdingRing;
        ctx.lineWidth = 6.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(
          st.x,
          st.y,
          ringR,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * Math.min(1, st.crowding)
        );
        ctx.stroke();
      }

      // Selection halo
      if (isSelected) {
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(st.x, st.y, r + 10, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Station geometric symbol
      ctx.fillStyle = theme.stationFill;
      ctx.strokeStyle = theme.stationStroke;
      ctx.lineWidth = st.hub ? 7.5 : 6.2;
      ctx.lineJoin = 'round';
      this._drawShapePath(ctx, st.shape, st.x, st.y, r);
      ctx.fill();
      ctx.stroke();

      // Station label
      ctx.font = st.hub ? '800 25px Inter, system-ui, sans-serif' : '700 22px Inter, system-ui, sans-serif';
      ctx.fillStyle = st.hub || st.crowding > 0.25 ? theme.label : theme.labelMuted;
      const lp = this._labelOffset(st, r);
      ctx.textAlign = lp.align;
      ctx.textBaseline = 'middle';
      ctx.fillText(st.name, st.x + lp.dx, st.y + lp.dy);

      // Queued passenger mini-shapes neatly beside station
      const qCount = Math.min(10, st.queue.length);
      if (qCount > 0) {
        const qBaseX = st.x + (lp.align === 'right' ? -r - 22 : r + 22);
        const qBaseY = st.y + (lp.dy > 0 ? -12 : 16);
        const stepX = lp.align === 'right' ? -17 : 17;
        ctx.fillStyle = theme.passenger;
        for (let i = 0; i < qCount; i++) {
          const row = Math.floor(i / 5);
          const col = i % 5;
          const px = qBaseX + col * stepX;
          const py = qBaseY + row * 17;
          this._drawShapePath(ctx, st.queue[i].destShape, px, py, 6.2);
          ctx.fill();
        }
      }

      ctx.restore();
    }
  }

  _labelOffset(st, r) {
    switch (st.labelPos) {
      case 'top':
        return { dx: 0, dy: -(r + 22), align: 'center' };
      case 'bottom':
        return { dx: 0, dy: r + 24, align: 'center' };
      case 'top-left':
        return { dx: -(r + 12), dy: -(r + 14), align: 'right' };
      case 'top-right':
        return { dx: r + 14, dy: -(r + 12), align: 'left' };
      case 'bottom-left':
        return { dx: -(r + 14), dy: r + 18, align: 'right' };
      case 'bottom-right':
        return { dx: r + 14, dy: r + 18, align: 'left' };
      case 'right':
      default:
        return { dx: r + 16, dy: -6, align: 'left' };
    }
  }

  _drawShapePath(ctx, shape, x, y, r) {
    ctx.beginPath();
    if (shape === 'square') {
      const s = r * 1.65;
      this._roundRect(ctx, x - s / 2, y - s / 2, s, s, r * 0.28);
    } else if (shape === 'triangle') {
      ctx.moveTo(x, y - r * 1.15);
      ctx.lineTo(x + r * 1.08, y + r * 0.85);
      ctx.lineTo(x - r * 1.08, y + r * 0.85);
      ctx.closePath();
    } else if (shape === 'diamond') {
      ctx.moveTo(x, y - r * 1.18);
      ctx.lineTo(x + r * 1.12, y);
      ctx.lineTo(x, y + r * 1.18);
      ctx.lineTo(x - r * 1.12, y);
      ctx.closePath();
    } else if (shape === 'pentagon') {
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / 5;
        const px = x + Math.cos(a) * r * 1.1;
        const py = y + Math.sin(a) * r * 1.1;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
  }

  _drawIncidents(ctx, sim, theme) {
    for (const inc of sim.incidents) {
      const pulse = 0.5 + 0.5 * Math.sin(this.animTime * 4.5);
      const isSelected = this.selectedIncidentId === inc.id;
      const badgeColor = inc.category === 'sickness' ? '#8B5CF6' : theme.alertBg;

      ctx.save();
      // Expanding pulse ring
      ctx.fillStyle = inc.category === 'sickness' ? 'rgba(139,92,246,0.24)' : theme.alertPulse;
      ctx.beginPath();
      ctx.arc(inc.x, inc.y, 34 + pulse * 14, 0, Math.PI * 2);
      ctx.fill();

      // Solid alert circle
      ctx.fillStyle = badgeColor;
      ctx.strokeStyle = isSelected ? '#FBBF24' : '#FFFFFF';
      ctx.lineWidth = isSelected ? 6 : 4.5;
      ctx.beginPath();
      ctx.arc(inc.x, inc.y, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Crisp symbol inside badge
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '900 26px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const icon = inc.repairDispatched ? '🔧' : inc.category === 'sickness' ? '+' : '!';
      ctx.fillText(icon, inc.x, inc.y + 1);

      // Compact pill tag above badge
      const tag = inc.shortLabel;
      ctx.font = '800 18px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(tag).width + 18;
      ctx.fillStyle = badgeColor;
      this._roundRect(ctx, inc.x - tw / 2, inc.y - 58, tw, 26, 13);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(tag, inc.x, inc.y - 44);

      ctx.restore();
    }
  }

  _drawWeatherParticles(ctx, sim, dtSeconds) {
    const w = sim.weather;
    if (w === 'clear') return;

    ctx.save();
    for (const p of this.particles) {
      if (w === 'rain') {
        p.y += 420 * p.speed * dtSeconds;
        p.x -= 85 * dtSeconds;
        ctx.strokeStyle = this.themeName === 'dark' ? 'rgba(147,197,253,0.32)' : 'rgba(37,99,235,0.22)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - 7, p.y + 24);
        ctx.stroke();
      } else if (w === 'snow' || w === 'freeze') {
        p.y += 110 * p.speed * dtSeconds;
        p.x += Math.sin(this.animTime * 2 + p.phase) * 30 * dtSeconds;
        ctx.fillStyle = this.themeName === 'dark' ? 'rgba(241,245,249,0.52)' : 'rgba(148,163,184,0.55)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 1.1, 0, Math.PI * 2);
        ctx.fill();
      } else if (w === 'leaves') {
        p.y += 95 * p.speed * dtSeconds;
        p.x += Math.sin(this.animTime * 2.2 + p.phase) * 55 * dtSeconds;
        ctx.fillStyle = 'rgba(217,119,6,0.48)';
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, p.size * 1.5, p.size * 0.75, p.phase + this.animTime, 0, Math.PI * 2);
        ctx.fill();
      } else if (w === 'heat') {
        // Subtle warm golden sun tint at top edge
        ctx.fillStyle = 'rgba(245,158,11,0.03)';
        ctx.fillRect(0, 0, MAP_WIDTH, 220);
        break;
      }

      if (p.y > MAP_HEIGHT + 30) {
        p.y = -20;
        p.x = Math.random() * MAP_WIDTH;
      }
      if (p.x < -30) p.x = MAP_WIDTH + 20;
      if (p.x > MAP_WIDTH + 30) p.x = -20;
    }
    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
}
