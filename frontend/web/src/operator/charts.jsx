import React, { useState } from 'react';

// In-house SVG charts for the vendor dashboard (no chart library). One series per chart, so colour carries no
// identity: the chart title names the series. Every chart has a hover tooltip and a table view.

const monthName = new Intl.DateTimeFormat('en-IN', { month: 'short' });
const monthLong = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' });
const toDate = (month) => new Date(month + '-01T00:00:00');

function niceMax(value, floor) {
  if (value <= floor) return floor;
  const step = 10 ** Math.floor(Math.log10(value));
  for (const factor of [1, 2, 2.5, 5, 10]) if (factor * step >= value) return factor * step;
  return value;
}

// A bar with only its data end rounded (4px), anchored square on the baseline.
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

/** Monthly columns: `points` is [{ month: 'YYYY-MM', value }]. */
// `floor` is the smallest axis maximum, so an empty or tiny series still gets a sensible scale.
export function MonthlyColumns({ title, points, format = String, valueLabel = 'Count', floor = 4 }) {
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
  const total = points.reduce((sum, p) => sum + p.value, 0);
  const active = hover == null ? null : points[hover];

  return (
    <figure className="chart">
      <figcaption>
        <h3>{title}</h3>
        <p>
          {format(total)} in the last {points.length} months
        </p>
      </figcaption>
      <div className="chart-plot" onMouseLeave={() => setHover(null)}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title}: ${points.map((p) => `${monthLong.format(toDate(p.month))} ${format(p.value)}`).join(', ')}`}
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
            const first = index === 0 || point.month.endsWith('-01');
            return (
              <g key={point.month}>
                {hover === index && (
                  <rect className="hover-band" x={pad.left + slot * index} y={pad.top} width={slot} height={plotH} />
                )}
                <path className="bar" d={barPath(x, y(point.value), barW, pad.top + plotH - y(point.value))} />
                <text className="tick" x={x + barW / 2} y={height - 8} textAnchor="middle">
                  {monthName.format(toDate(point.month))}
                  {first ? ` ${point.month.slice(2, 4)}` : ''}
                </text>
                {/* The hit target is the whole column, taller and wider than the bar. */}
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
            <span>{monthLong.format(toDate(active.month))}</span>
          </div>
        )}
      </div>
      <TableView
        caption={title}
        columns={['Month', valueLabel]}
        rows={points.map((p) => [monthLong.format(toDate(p.month)), format(p.value)])}
      />
    </figure>
  );
}

/** Ranked horizontal bars with direct labels: `items` is [{ label, value, note? }]. */
export function BarList({ title, items, format = String, subtitle }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...items.map((item) => item.value));
  const total = items.reduce((sum, item) => sum + item.value, 0);
  return (
    <figure className="chart">
      <figcaption>
        <h3>{title}</h3>
        <p>{subtitle ?? `${format(total)} in total`}</p>
      </figcaption>
      {items.length ? (
        <ul className="bar-list" onMouseLeave={() => setHover(null)}>
          {items.map((item, index) => (
            <li
              key={item.label}
              className={hover === index ? 'hovered' : undefined}
              onMouseEnter={() => setHover(index)}
              title={`${item.label}: ${format(item.value)}${total ? ` (${Math.round((item.value / total) * 100)}%)` : ''}`}
            >
              <span className="bar-label">
                {item.label}
                {item.note && <small> · {item.note}</small>}
              </span>
              <span className="bar-track" aria-hidden="true">
                <span
                  className="bar-fill"
                  style={{ width: item.value ? `max(4px, ${(item.value / max) * 100}%)` : 0 }}
                />
              </span>
              <span className="bar-value">{format(item.value)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">No data yet.</p>
      )}
    </figure>
  );
}
