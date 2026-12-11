import React from 'react';

import { formatDate, formatPaise, humanize } from './format.js';

// Printable fee documents (invoice and receipt) on the institute's letterhead. One layout for staff and the
// student app. Printing prints only the document (see .fee-doc in styles.css).

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const belowHundred = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`);
const belowThousand = (n) =>
  n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ' ' + belowHundred(n % 100) : ''}` : belowHundred(n);

/** 125050 paise -> "Rupees One Thousand Two Hundred Fifty and Fifty Paise Only" (Indian grouping). */
export function amountInWords(paise) {
  const total = Math.round(Math.abs(Number(paise) || 0));
  let rupees = Math.floor(total / 100);
  const rest = total % 100;
  const parts = [];
  for (const [size, name] of [
    [10000000, 'Crore'],
    [100000, 'Lakh'],
    [1000, 'Thousand'],
  ]) {
    if (rupees >= size) {
      parts.push(`${belowThousand(Math.floor(rupees / size))} ${name}`);
      rupees %= size;
    }
  }
  if (rupees) parts.push(belowThousand(rupees));
  const words = parts.join(' ') || 'Zero';
  return `Rupees ${words}${rest ? ` and ${belowHundred(rest)} Paise` : ''} Only`;
}

const initialsOf = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

const STAMPS = {
  PAID: ['paid', 'Paid'],
  PARTIALLY_PAID: ['partial', 'Part paid'],
  UNPAID: ['due', 'Due'],
  CANCELLED: ['void', 'Cancelled'],
};

/** Receipt or invoice data, from GET /fees/receipts/:id or GET /fees/invoices/:id, in one shape. */
const fromReceipt = (r) => ({
  kind: 'Fee receipt',
  number: r.receiptNumber,
  dates: [
    ['Receipt date', formatDate(r.issuedAt ?? r.paidAt)],
    ['Invoice', r.invoiceNumber],
    ...(r.invoiceDueDate ? [['Due date', formatDate(r.invoiceDueDate)]] : []),
  ],
  institute: {
    name: r.instituteName,
    code: r.instituteCode,
    address: r.instituteAddress,
    phone: r.institutePhone,
    email: r.instituteEmail,
  },
  student: { name: r.studentName, code: r.studentCode },
  description: r.description,
  gross: r.invoiceGrossPaise,
  discount: r.invoiceDiscountPaise,
  lateFee: r.invoiceLateFeePaise,
  paid: r.invoicePaidPaise,
  status: r.invoiceStatus,
  headline: ['Amount received', r.amountPaise],
  payments: [
    {
      id: r.id,
      paidAt: r.paidAt,
      method: r.method,
      reference: r.reference,
      amountPaise: r.amountPaise,
      receiptNumber: r.receiptNumber,
    },
  ],
});

const fromInvoice = (i) => ({
  kind: 'Fee invoice',
  number: i.invoiceNumber,
  dates: [
    ['Invoice date', formatDate(i.createdAt)],
    ['Due date', formatDate(i.dueDate)],
    ...(i.billingPeriod ? [['Period', i.billingPeriod]] : []),
  ],
  institute: i.institute ?? {},
  student: { name: i.studentName, code: i.studentCode },
  description: i.description,
  gross: i.grossPaise,
  discount: i.discountPaise,
  lateFee: i.lateFeePaise,
  paid: i.paidPaise,
  status: i.status,
  headline: [i.status === 'PAID' ? 'Paid in full' : 'Balance due', i.status === 'PAID' ? i.paidPaise : i.balancePaise],
  payments: i.payments ?? [],
});

export function FeeDocument({ receipt, invoice }) {
  const d = receipt ? fromReceipt(receipt) : fromInvoice(invoice);
  const net = Number(d.gross) - Number(d.discount ?? 0) + Number(d.lateFee ?? 0);
  const balance = net - Number(d.paid ?? 0);
  const [stampClass, stampText] = STAMPS[d.status] ?? ['due', humanize(d.status ?? '')];
  const contact = [d.institute.phone, d.institute.email].filter(Boolean).join(' · ');
  return (
    <article className="fee-doc" aria-label={`${d.kind} ${d.number}`}>
      <header className="doc-head">
        <div className="doc-brand">
          <span className="doc-logo" aria-hidden="true">
            {initialsOf(d.institute.name)}
          </span>
          <div>
            <strong>{d.institute.name}</strong>
            {d.institute.address && <small>{d.institute.address}</small>}
            {contact && <small>{contact}</small>}
          </div>
        </div>
        <div className="doc-title">
          <span>{d.kind}</span>
          <strong>{d.number}</strong>
        </div>
      </header>

      <section className="doc-parties">
        <div>
          <small>Billed to</small>
          <strong>{d.student.name}</strong>
          <span>Student code {d.student.code}</span>
        </div>
        <dl>
          {d.dates.map(([term, value]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="doc-headline">
        <div>
          <small>{d.headline[0]}</small>
          <strong>{formatPaise(d.headline[1])}</strong>
          <em>{amountInWords(d.headline[1])}</em>
        </div>
        <span className={'doc-stamp ' + stampClass}>{stampText}</span>
      </div>

      <table className="doc-lines">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Description</th>
            <th scope="col">Amount</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td>
            <td>{d.description}</td>
            <td>{formatPaise(d.gross)}</td>
          </tr>
          {Number(d.lateFee) > 0 && (
            <tr>
              <td>2</td>
              <td>Late fee</td>
              <td>{formatPaise(d.lateFee)}</td>
            </tr>
          )}
        </tbody>
      </table>

      <div className="doc-bottom">
        <div className="doc-payments">
          <small>Payments</small>
          {d.payments.length ? (
            <ul>
              {d.payments.map((p) => (
                <li key={p.id}>
                  <span>
                    {formatDate(p.paidAt)} · {humanize(p.method)}
                    {p.reference ? ` · ${p.reference}` : ''}
                    {p.receiptNumber ? ` · ${p.receiptNumber}` : ''}
                  </span>
                  <strong>
                    {formatPaise(p.amountPaise)}
                    {Number(p.refundedPaise) > 0 && <em> (refunded {formatPaise(p.refundedPaise)})</em>}
                  </strong>
                </li>
              ))}
            </ul>
          ) : (
            <p>No payment yet.</p>
          )}
        </div>
        <dl className="doc-totals">
          <div>
            <dt>Subtotal</dt>
            <dd>{formatPaise(Number(d.gross) + Number(d.lateFee ?? 0))}</dd>
          </div>
          {Number(d.discount) > 0 && (
            <div>
              <dt>Discount</dt>
              <dd>− {formatPaise(d.discount)}</dd>
            </div>
          )}
          <div>
            <dt>Total</dt>
            <dd>{formatPaise(net)}</dd>
          </div>
          <div>
            <dt>Paid</dt>
            <dd>{formatPaise(d.paid)}</dd>
          </div>
          <div className="grand">
            <dt>Balance</dt>
            <dd>{formatPaise(Math.max(0, balance))}</dd>
          </div>
        </dl>
      </div>

      <footer className="doc-foot">
        <p>This is a computer-generated document and needs no signature.</p>
        <div className="doc-sign">
          <span />
          <small>Authorised signatory</small>
        </div>
      </footer>
    </article>
  );
}

/** Print button for a fee document (prints the document only). */
export function PrintButton({ label = 'Print / Save as PDF' }) {
  return (
    <button type="button" className="primary no-print" onClick={() => window.print()}>
      {label}
    </button>
  );
}
