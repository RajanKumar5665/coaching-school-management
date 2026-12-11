import dns from 'node:dns/promises';

export const checkDomainDnsRecords = async ({ domain, expectedToken, expectedCnameTarget }) => {
  const txtHost = `_edu-verify.${domain}`;
  let txtVerified = false;
  let cnameVerified = false;
  const details = { txtHost, expectedCnameTarget, observedTxt: [], observedCname: [] };

  try {
    const txtRecords = await dns.resolveTxt(txtHost);
    const flatTxt = txtRecords.map((parts) => parts.join(''));
    details.observedTxt = flatTxt;
    txtVerified = flatTxt.includes(expectedToken);
  } catch {
    txtVerified = false;
  }

  try {
    const cnameRecords = await dns.resolveCname(domain);
    details.observedCname = cnameRecords;
    const normalizedTarget = expectedCnameTarget.toLowerCase().replace(/\.$/, '');
    cnameVerified = cnameRecords.some((record) => record.toLowerCase().replace(/\.$/, '') === normalizedTarget);
  } catch {
    cnameVerified = false;
  }

  return {
    verified: txtVerified || cnameVerified,
    txtVerified,
    cnameVerified,
    details,
  };
};
