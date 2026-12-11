import React from 'react';

// Shared formatting and the generic table used across the console.
export const count = new Intl.NumberFormat('en-IN');
export const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
export const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' });
export const label = (value) => value.replaceAll('_', ' ').toLowerCase();

export function display(key, value) {
  if (value == null || value === '') return '—';
  if (React.isValidElement(value)) return value;
  if (key === 'code') return value;
  if (/Paise$/.test(key)) return money.format(value / 100);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return count.format(value);
  if (typeof value === 'object') return <code>{JSON.stringify(value)}</code>;
  if (/(At|_at)$/.test(key) && Number.isFinite(Date.parse(value))) return date.format(new Date(value));
  if (/status|priority/i.test(key)) return <span className={'badge ' + value.toLowerCase()}>{label(value)}</span>;
  return /^[A-Z_]+$/.test(value) ? label(value) : value;
}

export function Table({ columns, rows, actions }) {
  if (!rows.length) return <p className="empty">No records found.</p>;
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {Object.entries(columns).map(([key, title]) => (
              <th key={key} scope="col">
                {title}
              </th>
            ))}
            {actions && <th scope="col">Actions</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id || row.key}>
              {Object.keys(columns).map((key) => (
                <td key={key}>{display(key, row[key])}</td>
              ))}
              {actions && (
                <td>
                  <div className="actions">{actions(row)}</div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
