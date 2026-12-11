import React from 'react';

import { Loaded, useResource } from '../ui.jsx';

const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

function Item({ item, pageKeys }) {
  const vendor = item.completedBy === 'VENDOR';
  const link = !vendor && item.page && pageKeys.includes(item.page) ? item.page : null;
  return (
    <li className={'check-item' + (item.done ? ' done' : '')}>
      <span className="check-mark" aria-hidden="true">
        {item.done ? '✓' : '○'}
      </span>
      <div>
        <strong>{item.title}</strong>
        <span className={'tag ' + (item.required ? 'required' : 'optional')}>
          {item.required ? 'Required' : 'Optional'}
        </span>
        <p>{item.hint}</p>
        {!item.done && vendor && <p className="help">Northstar completes this step for you.</p>}
      </div>
      <span className="check-status">
        <span className="visually-hidden">{item.done ? 'Done' : 'Not done'}</span>
        {!item.done && link && (
          <a className="button" href={'#' + link}>
            Open
          </a>
        )}
      </span>
    </li>
  );
}

/** Onboarding checklist: every item is checked live against real data, never ticked by hand. */
export function SetupPage({ client, pageKeys = [] }) {
  const resource = useResource(client, '/setup-checklist');
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Setup checklist</h1>
          <p>Steps update on their own as you finish them. Northstar decides which steps are required.</p>
        </div>
      </header>
      <Loaded resource={resource} what="the checklist">
        {({ items, requiredTotal, requiredDone, complete }) => (
          <>
            <section className="panel">
              <strong>
                {complete ? 'All required steps are done.' : `${requiredDone} of ${requiredTotal} required steps done`}
              </strong>
              <div
                className="progress"
                role="progressbar"
                aria-label="Required steps done"
                aria-valuemin={0}
                aria-valuemax={requiredTotal}
                aria-valuenow={requiredDone}
              >
                <span style={{ width: `${percent(requiredDone, requiredTotal)}%` }} />
              </div>
            </section>
            <ul className="checklist">
              {items.map((item) => (
                <Item key={item.code} item={item} pageKeys={pageKeys} />
              ))}
            </ul>
          </>
        )}
      </Loaded>
    </>
  );
}
