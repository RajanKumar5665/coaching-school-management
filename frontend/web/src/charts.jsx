import React, { useState } from 'react';

// In-house SVG charts (no chart library), the same marks as the operator console. One series per chart, so
// colour carries no identity; the title names the series. Every chart has a hover tooltip and a table view.

const monthShort = new Intl.DateTimeFormat('en-IN', { month: 'short' });
const monthLong = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' });
const dayShort = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const dayLong = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'long' });

/** { month: 'YYYY-MM', value } -> chart points. */
export const monthPoints = (rows, key) =>
  rows.map((row) => {
    const d = new Date(row.month + '-01T00:00:00');
    return {
      key: row.month,
      tick: monthShort.format(d) + (row.month.endsWith('-01') ? ` ${row.month.slice(2, 4)}` : ''),
      title: monthLong.format(d),
      value: Number(row[key]),
    };
  });

/** { date: 'YYYY-MM-DD', value } -> chart points. */
export const dayPoints = (rows, key) =>
  rows.map((row) => {
    const d = new Date(row.date + 'T00:00:00');
    return { key: row.date, tick: dayShort.format(d), title: dayLong.format(d), value: Number(row[key]) };
  });

function niceMax(value, floor) {
  if (value <= floor) return floor;
  const step = 10 ** Math.floor(Math.log10(value));
  for (const factor of [1, 2, 2.5, 5, 10]) if (factor * step >= value) return factor * step;
  return value;
}

// Only the data end is rounded (4px); the bar sits square on the baseline.
function barPath(x, y, width, height) {
  if (height <= 0) return '';
  const r = Math.min(4, width / 2, height);
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

function TableView({ caption, columns, rows }) {
  return (
    <details className="chart-table">
      <summary>View as table</summary>
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row[0]}>
              {row.map((cell, index) => (
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/**
 * Columns over time. `points`: [{ key, tick, title, value }]. `floor` is the smallest axis maximum, so an
 * empty series still gets a sensible scale. Every other tick label is hidden when there are many points.
 */
export function Columns({ title, subtitle, points, format = String, valueLabel = 'Count', floor = 4 }) {
  const [hover, setHover] = useState(null);
  const width = 560;
  const height = 200;
  const pad = { top: 12, right: 8, bottom: 26, left: 52 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = niceMax(Math.max(0, ...points.map((p) => p.value)), floor);
  const slot = plotW / Math.max(points.length, 1);
  const barW = Math.min(28, slot * 0.6);
  const y = (value) => pad.top + plotH - (value / max) * plotH;
  const ticks = [0, max / 2, max];
  const sparse = points.length > 12;
  const active = hover == null ? null : points[hover];

  return (
    <figure className="chart">
      <figcaption>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </figcaption>
      <div className="chart-plot" onMouseLeave={() => setHover(null)}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title}: ${points.map((p) => `${p.title} ${format(p.value)}`).join(', ')}`}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                className={tick === 0 ? 'baseline' : 'grid'}
                x1={pad.left}
                x2={width - pad.right}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text className="tick" x={pad.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">
                {format(tick)}
              </text>
            </g>
          ))}
          {points.map((point, index) => {
            const x = pad.left + slot * index + (slot - barW) / 2;
            return (
              <g key={point.key}>
                {hover === index && (
                  <rect className="hover-band" x={pad.left + slot * index} y={pad.top} width={slot} height={plotH} />
                )}
                <path className="bar" d={barPath(x, y(point.value), barW, pad.top + plotH - y(point.value))} />
                {(!sparse || index % 2 === points.length % 2) && (
                  <text className="tick" x={x + barW / 2} y={height - 8} textAnchor="middle">
                    {point.tick}
                  </text>
                )}
                <rect
                  className="hit"
                  x={pad.left + slot * index}
                  y={pad.top}
                  width={slot}
                  height={plotH}
                  onMouseEnter={() => setHover(index)}
                />
              </g>
            );
          })}
        </svg>
        {active && (
          <div
            className="chart-tooltip"
            role="status"
            style={{
              left: `${((pad.left + slot * hover + slot / 2) / width) * 100}%`,
              top: `${(y(active.value) / height) * 100}%`,
            }}
          >
            <strong>{format(active.value)}</strong>
            <span>{active.title}</span>
          </div>
        )}
      </div>
      <TableView
        caption={title}
        columns={['Period', valueLabel]}
        rows={points.map((p) => [p.title, format(p.value)])}
      />
    </figure>
  );
}

/** Ranked horizontal bars with direct labels: `items` is [{ label, value, note? }]. */
export function BarList({ title, subtitle, items, format = String, max: fixedMax, empty = 'No data yet.' }) {
  const [hover, setHover] = useState(null);
  const max = fixedMax ?? Math.max(1, ...items.map((item) => item.value));
  return (
    <figure className="chart">
      <figcaption>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </figcaption>
      {items.length ? (
        <ul className="bar-list" onMouseLeave={() => setHover(null)}>
          {items.map((item, index) => (
            <li
              key={item.label}
              className={hover === index ? 'hovered' : undefined}
              onMouseEnter={() => setHover(index)}
              title={`${item.label}: ${format(item.value)}${item.note ? ` (${item.note})` : ''}`}
            >
              <span className="bar-label">{item.label}</span>
              <span className="bar-track" aria-hidden="true">
                <span
                  className="bar-fill"
                  style={{ width: item.value ? `max(4px, ${(item.value / max) * 100}%)` : 0 }}
                />
              </span>
              <span className="bar-value">
                {format(item.value)}
                {item.note && <small> {item.note}</small>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">{empty}</p>
      )}
    </figure>
  );
}
