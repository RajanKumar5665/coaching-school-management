import { contentDisposition } from '../../../../integrations/storage/storage.integration.js';

/** Tenant context passed to institute services; built only from authenticated, server-resolved data. */
export const tenantCtx = (req) => ({
  instituteId: req.instituteContext.instituteId,
  memberId: req.instituteContext.memberId,
  roleCode: req.instituteContext.roleCode,
  instituteType: req.instituteContext.instituteType,
  permissions: req.instituteContext.permissions,
  databaseMode: req.instituteContext.databaseMode,
  modules: req.instituteContext.modules,
  // Branch access, resolved server-side from member_branch_access (never from the client).
  allBranches: req.instituteContext.allBranches,
  branches: req.instituteContext.branches,
  selectedBranchId: req.instituteContext.selectedBranchId,
  branchScope: req.instituteContext.branchScope,
  writeBranchId: req.instituteContext.writeBranchId,
  userId: req.auth.actorId,
  ipAddress: req.ip,
  userAgent: req.get('user-agent') || null,
});

/** Turns a service call into the standard response; paginated results become data + meta.pagination. */
export const respond =
  (fn, { status = 200, message = 'OK' } = {}) =>
  async (req, res) => {
    const result = await fn(tenantCtx(req), req);
    if (result && Array.isArray(result.items) && result.pagination) {
      return res
        .status(status)
        .json({ success: true, message, data: result.items, meta: { pagination: result.pagination } });
    }
    return res.status(status).json({ success: true, message, data: result });
  };

/** Sends a generated PDF ({ fileName, pdf }) inline, sandboxed. */
export const sendPdf = (res, { fileName, pdf }) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', pdf.length);
  res.setHeader('Content-Disposition', contentDisposition(fileName, 'inline'));
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.status(200).end(pdf);
};
