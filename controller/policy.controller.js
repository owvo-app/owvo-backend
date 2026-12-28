import httpStatus from "http-status";
import AppError from "../errors/AppError.js";
import { CookieConsent } from "../model/cookieConsent.model.js";
import {
  POLICY_AUDIENCES,
  POLICY_TYPES_BY_AUDIENCE,
  PolicyDocument,
} from "../model/policyDocument.model.js";
import { PolicyAcceptance } from "../model/policyAcceptance.model.js";
import { User } from "../model/user.model.js";
import catchAsync from "../utils/catch.Async.js";
import { ensurePolicyDocumentsSeeded } from "../utils/policySeed.util.js";
import sendResponse from "../utils/sendResponse.js";

/**
 * Policies phase (2026-12-29) — client documents v1.0.
 *
 * Public:  GET  /policies?audience=customer|provider
 *          GET  /policies/:audience/:type
 * Auth:    POST /policies/accept
 *          GET  /policies/my-status
 *          POST /policies/cookie-consent
 *          GET  /policies/cookie-consent/me
 * Admin:   /admin/policies* (route/admin.route.js, menu key "policies")
 *
 * Acceptance history PolicyAcceptance rows mein rehti hai; current
 * status User.policyAcceptance flags + per-document version fields par.
 * Cookie consent bilkul alag collection hai.
 */

// ─── Helpers ────────────────────────────────────────────────────────────────

// Render/proxy ke peeche asal client IP X-Forwarded-For ke pehle hisse
// mein hota hai (washer.controller wala hi usool).
export const getPolicyRequestIp = (req) => {
  const forwarded = req?.headers?.["x-forwarded-for"];
  if (forwarded) return String(forwarded).split(",")[0].trim();
  return req?.socket?.remoteAddress || req?.ip || "";
};

export const audienceForRole = (role) =>
  role === "provider" ? "provider" : "customer";

const assertAudience = (audience) => {
  if (!POLICY_AUDIENCES.includes(audience)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "audience must be 'customer' or 'provider'"
    );
  }
  return audience;
};

const assertTypeForAudience = (audience, type) => {
  if (!POLICY_TYPES_BY_AUDIENCE[audience].includes(type)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Unknown policy document '${type}' for audience '${audience}'`
    );
  }
};

// Document type -> User.policyAcceptance flag prefix.
// Provider ke purane flags (washerAgreement/safetyGuidelines/
// privacyPolicy) waisay hi istemal hote hain taake search eligibility
// (jo inhi flags ko dekhti hai) na toote; customer + cookie ke naye
// flags user.model.js mein jode gaye hain.
const FLAG_PREFIX_BY_TYPE = {
  customer_agreement: "customerAgreement",
  cancellation_refund: "cancellationRefund",
  provider_agreement: "washerAgreement",
  safety_guidelines: "safetyGuidelines",
  privacy_policy: "privacyPolicy",
  cookie_policy: "cookiePolicy",
};

const toPublicDocument = (doc) => ({
  audience: doc.audience,
  type: doc.type,
  title: doc.title,
  version: doc.version,
  effectiveDate: doc.effectiveDate,
  body: doc.body,
  publishedAt: doc.publishedAt || null,
});

const toAdminDocument = (doc) => ({
  _id: doc._id,
  ...toPublicDocument(doc),
  status: doc.status,
  publishedBy: doc.publishedBy || null,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

const toConsentPayload = (consent) =>
  consent
    ? {
        essential: true,
        analytics: Boolean(consent.analytics),
        functional: Boolean(consent.functional),
        advertising: Boolean(consent.advertising),
        version: consent.version || "",
        source: consent.source || "",
        audience: consent.audience,
        createdAt: consent.createdAt,
        updatedAt: consent.updatedAt,
      }
    : null;

const getPublishedDocuments = async (audience) => {
  await ensurePolicyDocumentsSeeded();
  const docs = await PolicyDocument.find({
    audience,
    status: "published",
  }).lean();
  // Client document wali tartib (agreement pehle, cookie/safety aakhir).
  const order = POLICY_TYPES_BY_AUDIENCE[audience];
  return docs.sort(
    (a, b) => order.indexOf(a.type) - order.indexOf(b.type)
  );
};

/**
 * documents input ko saaf {type, version} list mein badalta hai.
 * Dono shaklein chalti hain: [{type, version}] aur ["customer_agreement"]
 * (version phir fallbackVersion se aata hai — registration payload
 * {documents, version} wali shakal ke liye).
 */
export const normalizePolicyDocumentsInput = (
  documents,
  fallbackVersion = ""
) => {
  if (!Array.isArray(documents) || documents.length === 0) return [];
  const seen = new Set();
  const normalized = [];
  for (const entry of documents) {
    const type =
      typeof entry === "string" ? entry.trim() : String(entry?.type || "").trim();
    if (!type || seen.has(type)) continue;
    seen.add(type);
    const version =
      typeof entry === "object" && entry?.version
        ? String(entry.version).trim()
        : String(fallbackVersion || "").trim();
    normalized.push({ type, version });
  }
  return normalized;
};

/**
 * Acceptance rows likhta hai + User.policyAcceptance flags update karta
 * hai. POST /policies/accept aur registration dono yahi istemal karte
 * hain. Version khaali ho to current published version record hota hai
 * (registration par app version bhejti hai, phir bhi hifazat).
 */
export const recordPolicyAcceptances = async (
  user,
  documents,
  { device = "", appVersion = "", ipAddress = "", source = "app" } = {}
) => {
  const audience = audienceForRole(user.role);
  const normalized = normalizePolicyDocumentsInput(documents);
  if (normalized.length === 0) return [];

  for (const { type } of normalized) assertTypeForAudience(audience, type);

  await ensurePolicyDocumentsSeeded();
  const published = await PolicyDocument.find({
    audience,
    status: "published",
    type: { $in: normalized.map((d) => d.type) },
  })
    .select("type version")
    .lean();
  const currentVersionByType = Object.fromEntries(
    published.map((d) => [d.type, d.version])
  );

  const now = new Date();
  const rows = normalized.map(({ type, version }) => ({
    user: user._id,
    role: user.role,
    audience,
    type,
    version: version || currentVersionByType[type] || "",
    acceptedAt: now,
    device: String(device || "").slice(0, 200),
    appVersion: String(appVersion || "").slice(0, 50),
    ipAddress: String(ipAddress || "").slice(0, 100),
    source: String(source || "app").slice(0, 50),
  }));

  const created = await PolicyAcceptance.insertMany(rows);

  user.policyAcceptance = user.policyAcceptance || {};
  for (const row of rows) {
    const prefix = FLAG_PREFIX_BY_TYPE[row.type];
    if (!prefix) continue;
    user.policyAcceptance[`${prefix}Accepted`] = true;
    user.policyAcceptance[`${prefix}AcceptedAt`] = now;
    user.policyAcceptance[`${prefix}Version`] = row.version;
  }
  // Provider ka purana overall version field: Provider Agreement accept
  // honay par naye document version par aa jata hai. Search eligibility
  // sirf flags dekhti hai, is liye purane accepted provider version
  // bump ke baad bhi eligible rehte hain jab tak re-accept na karein —
  // re-acceptance ka prompt my-status ke upToDate=false se aata hai.
  const agreementRow = rows.find((r) => r.type === "provider_agreement");
  if (agreementRow) user.policyAcceptance.version = agreementRow.version;
  await user.save();

  return created;
};

export const recordCookieConsent = async (
  user,
  consent,
  { device = "", appVersion = "", ipAddress = "" } = {}
) => {
  const audience = audienceForRole(user.role);
  let version = String(consent?.version || "").trim();
  if (!version) {
    await ensurePolicyDocumentsSeeded();
    const cookieDoc = await PolicyDocument.findOne({
      audience,
      type: "cookie_policy",
      status: "published",
    })
      .select("version")
      .lean();
    version = cookieDoc?.version || "";
  }
  return CookieConsent.create({
    user: user._id,
    role: user.role,
    audience,
    essential: true, // hamesha — client jo bheje, server yahi likhta hai
    analytics: consent?.analytics === true,
    functional: consent?.functional === true,
    advertising: consent?.advertising === true,
    version,
    source: String(consent?.source || "account").slice(0, 50),
    device: String(device || consent?.device || "").slice(0, 200),
    appVersion: String(appVersion || consent?.appVersion || "").slice(0, 50),
    ipAddress: String(ipAddress || "").slice(0, 100),
  });
};

const buildMyStatus = async (user, audience) => {
  const published = await getPublishedDocuments(audience);
  const latestRows = await PolicyAcceptance.aggregate([
    { $match: { user: user._id, audience } },
    { $sort: { acceptedAt: -1, createdAt: -1 } },
    {
      $group: {
        _id: "$type",
        version: { $first: "$version" },
        acceptedAt: { $first: "$acceptedAt" },
      },
    },
  ]);
  const latestByType = Object.fromEntries(
    latestRows.map((r) => [r._id, r])
  );

  const documents = published.map((doc) => {
    const latest = latestByType[doc.type];
    let acceptedVersion = latest?.version || null;
    let acceptedAt = latest?.acceptedAt || null;

    // Purana provider jis ne v1.0 se pehle purani checklist accept ki
    // thi: us ki koi PolicyAcceptance row nahi, lekin flag + purana
    // version (2026-06-03) maujood hai. Wahi acceptedVersion dikhta
    // hai taake upToDate=false aaye aur app re-acceptance maange —
    // eligibility flags se chalti rehti hai, provider band nahi hota.
    if (!latest) {
      const prefix = FLAG_PREFIX_BY_TYPE[doc.type];
      if (prefix && user.policyAcceptance?.[`${prefix}Accepted`]) {
        acceptedVersion =
          user.policyAcceptance?.[`${prefix}Version`] ||
          user.policyAcceptance?.version ||
          null;
        acceptedAt = user.policyAcceptance?.[`${prefix}AcceptedAt`] || null;
      }
    }

    return {
      type: doc.type,
      title: doc.title,
      currentVersion: doc.version,
      acceptedVersion,
      acceptedAt,
      upToDate: Boolean(acceptedVersion) && acceptedVersion === doc.version,
    };
  });

  const latestConsent = await CookieConsent.findOne({ user: user._id })
    .sort({ createdAt: -1 })
    .lean();

  return {
    audience,
    documents,
    allUpToDate: documents.every((d) => d.upToDate),
    cookieConsent: toConsentPayload(latestConsent),
  };
};

// ─── Public ─────────────────────────────────────────────────────────────────

export const getPolicies = catchAsync(async (req, res) => {
  const audience = assertAudience(
    String(req.query.audience || "customer").trim()
  );
  const docs = await getPublishedDocuments(audience);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policies retrieved successfully",
    data: docs.map(toPublicDocument),
  });
});

export const getPolicyDocument = catchAsync(async (req, res) => {
  const audience = assertAudience(String(req.params.audience || "").trim());
  const type = String(req.params.type || "").trim();
  assertTypeForAudience(audience, type);
  await ensurePolicyDocumentsSeeded();
  const doc = await PolicyDocument.findOne({
    audience,
    type,
    status: "published",
  }).lean();
  if (!doc) {
    throw new AppError(httpStatus.NOT_FOUND, "Policy document not found");
  }
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policy document retrieved successfully",
    data: toPublicDocument(doc),
  });
});

// ─── Authenticated user ─────────────────────────────────────────────────────

export const acceptPolicies = catchAsync(async (req, res) => {
  const { documents, device, appVersion } = req.body || {};
  const normalized = normalizePolicyDocumentsInput(documents);
  if (normalized.length === 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "documents is required: [{ type, version }]"
    );
  }

  const audience = audienceForRole(req.user.role);
  for (const { type } of normalized) assertTypeForAudience(audience, type);

  // Version ki sakhti: jo version accept ho raha hai wahi current
  // published hona chahiye, warna purani copy accept karne ka record
  // ban jayega. App ko 409 par documents dobara load karke dikhane
  // chahiyein.
  await ensurePolicyDocumentsSeeded();
  const published = await PolicyDocument.find({
    audience,
    status: "published",
    type: { $in: normalized.map((d) => d.type) },
  })
    .select("type version")
    .lean();
  const currentByType = Object.fromEntries(
    published.map((d) => [d.type, d.version])
  );
  for (const { type, version } of normalized) {
    if (!currentByType[type]) {
      throw new AppError(
        httpStatus.NOT_FOUND,
        `Policy document '${type}' is not published`
      );
    }
    if (version && version !== currentByType[type]) {
      throw new AppError(
        httpStatus.CONFLICT,
        `Policy document '${type}' has been updated to version ${currentByType[type]}. Please review the latest version.`
      );
    }
  }

  await recordPolicyAcceptances(
    req.user,
    normalized.map(({ type, version }) => ({
      type,
      version: version || currentByType[type],
    })),
    {
      device,
      appVersion,
      ipAddress: getPolicyRequestIp(req),
      source: String(req.body?.source || "app").slice(0, 50),
    }
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policy acceptance recorded",
    data: await buildMyStatus(req.user, audience),
  });
});

export const getMyPolicyStatus = catchAsync(async (req, res) => {
  const audience = req.query.audience
    ? assertAudience(String(req.query.audience).trim())
    : audienceForRole(req.user.role);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policy status retrieved successfully",
    data: await buildMyStatus(req.user, audience),
  });
});

export const saveCookieConsent = catchAsync(async (req, res) => {
  const consent = await recordCookieConsent(req.user, req.body || {}, {
    device: req.body?.device,
    appVersion: req.body?.appVersion,
    ipAddress: getPolicyRequestIp(req),
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Cookie preferences saved",
    data: toConsentPayload(consent.toObject()),
  });
});

export const getMyCookieConsent = catchAsync(async (req, res) => {
  const consent = await CookieConsent.findOne({ user: req.user._id })
    .sort({ createdAt: -1 })
    .lean();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Cookie preferences retrieved successfully",
    data: toConsentPayload(consent),
  });
});

// ─── Admin (protect + hasDashboardMenu("policies")) ─────────────────────────

const publishDocument = async (doc, publishedBy) => {
  // Ek audience+type ki sirf ek published row: baaqi archived.
  await PolicyDocument.updateMany(
    {
      audience: doc.audience,
      type: doc.type,
      status: "published",
      _id: { $ne: doc._id },
    },
    { $set: { status: "archived" } }
  );
  doc.status = "published";
  doc.publishedAt = new Date();
  doc.publishedBy = publishedBy || null;
  await doc.save();
  return doc;
};

export const adminGetPolicies = catchAsync(async (req, res) => {
  await ensurePolicyDocumentsSeeded();
  const filter = {};
  if (req.query.audience) {
    filter.audience = assertAudience(String(req.query.audience).trim());
  }
  if (req.query.status) filter.status = String(req.query.status).trim();
  const docs = await PolicyDocument.find(filter)
    .sort({ audience: 1, type: 1, createdAt: -1 })
    .lean();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policies retrieved successfully",
    data: docs.map(toAdminDocument),
  });
});

export const adminCreatePolicy = catchAsync(async (req, res) => {
  const { audience, type, title, version, effectiveDate, body, status } =
    req.body || {};
  assertAudience(String(audience || "").trim());
  assertTypeForAudience(audience, String(type || "").trim());
  if (!title?.toString().trim() || !version?.toString().trim() || !body?.toString().trim()) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "title, version and body are required"
    );
  }
  const existing = await PolicyDocument.findOne({
    audience,
    type,
    version: String(version).trim(),
  }).lean();
  if (existing) {
    throw new AppError(
      httpStatus.CONFLICT,
      `Version ${version} of '${type}' already exists for ${audience}. Create a new version instead of overwriting history.`
    );
  }
  const doc = await PolicyDocument.create({
    audience,
    type,
    title: String(title).trim(),
    version: String(version).trim(),
    effectiveDate:
      String(effectiveDate || "").trim() || "[Date of publication]",
    body: String(body),
    status: "draft",
  });
  if (status === "published") await publishDocument(doc, req.user._id);
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Policy document created",
    data: toAdminDocument(doc.toObject()),
  });
});

export const adminUpdatePolicy = catchAsync(async (req, res) => {
  const doc = await PolicyDocument.findById(req.params.id);
  if (!doc) {
    throw new AppError(httpStatus.NOT_FOUND, "Policy document not found");
  }
  const { title, version, effectiveDate, body, status } = req.body || {};

  // Published/archived version ki pehchan (audience/type/version) nahi
  // badalti — nayi wording = nayi version row, warna acceptance records
  // ka matlab kho jayega. Draft par version badalna jaiz hai.
  if (version && String(version).trim() !== doc.version) {
    if (doc.status !== "draft") {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Version of a published or archived document cannot be changed. Create a new version."
      );
    }
    const clash = await PolicyDocument.findOne({
      audience: doc.audience,
      type: doc.type,
      version: String(version).trim(),
      _id: { $ne: doc._id },
    }).lean();
    if (clash) {
      throw new AppError(
        httpStatus.CONFLICT,
        `Version ${version} of '${doc.type}' already exists for ${doc.audience}.`
      );
    }
    doc.version = String(version).trim();
  }
  if (title !== undefined) doc.title = String(title).trim();
  if (effectiveDate !== undefined) {
    doc.effectiveDate =
      String(effectiveDate).trim() || "[Date of publication]";
  }
  if (body !== undefined) {
    if (!String(body).trim()) {
      throw new AppError(httpStatus.BAD_REQUEST, "body cannot be empty");
    }
    doc.body = String(body);
  }
  await doc.save();

  if (status === "published" && doc.status !== "published") {
    await publishDocument(doc, req.user._id);
  } else if (status === "draft" && doc.status === "published") {
    // Published ko wapas draft karna apps ko document se mehroom kar
    // dega — pehle nayi version publish karo, purani khud archive hogi.
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "A published document cannot be moved back to draft. Publish a new version instead."
    );
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policy document updated",
    data: toAdminDocument(doc.toObject()),
  });
});

export const adminPublishPolicy = catchAsync(async (req, res) => {
  const doc = await PolicyDocument.findById(req.params.id);
  if (!doc) {
    throw new AppError(httpStatus.NOT_FOUND, "Policy document not found");
  }
  await publishDocument(doc, req.user._id);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policy document published",
    data: toAdminDocument(doc.toObject()),
  });
});

const parsePagination = (req) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  return { page, limit, skip: (page - 1) * limit };
};

const userIdsForSearch = async (search) => {
  const term = String(search || "").trim();
  if (!term) return null;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const users = await User.find({
    $or: [
      { name: { $regex: escaped, $options: "i" } },
      { email: { $regex: escaped, $options: "i" } },
    ],
  })
    .select("_id")
    .limit(500)
    .lean();
  return users.map((u) => u._id);
};

export const adminGetPolicyAcceptances = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.audience) {
    filter.audience = assertAudience(String(req.query.audience).trim());
  }
  if (req.query.type) filter.type = String(req.query.type).trim();
  const userIds = await userIdsForSearch(req.query.search);
  if (userIds) filter.user = { $in: userIds };

  const { page, limit, skip } = parsePagination(req);
  const [rows, total] = await Promise.all([
    PolicyAcceptance.find(filter)
      .sort({ acceptedAt: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("user", "name email role")
      .lean(),
    PolicyAcceptance.countDocuments(filter),
  ]);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Policy acceptances retrieved successfully",
    data: rows,
    meta: { page, limit, total },
  });
});

export const adminGetCookieConsents = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.audience) {
    filter.audience = assertAudience(String(req.query.audience).trim());
  }
  const userIds = await userIdsForSearch(req.query.search);
  if (userIds) filter.user = { $in: userIds };

  const { page, limit, skip } = parsePagination(req);
  const [rows, total] = await Promise.all([
    CookieConsent.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("user", "name email role")
      .lean(),
    CookieConsent.countDocuments(filter),
  ]);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Cookie consents retrieved successfully",
    data: rows,
    meta: { page, limit, total },
  });
});
