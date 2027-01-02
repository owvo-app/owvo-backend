import PDFDocument from "pdfkit";

/**
 * Provider earnings / payout / tax statement PDF (black & white, A4).
 *
 * Ye sirf rendering hai — saara hisaab caller (washer.controller
 * getWalletStatementPdf) pehle se kar ke deta hai, taake ye file
 * stubbed data ke saath alag se test ho sakay. Koi dummy data nahi:
 * jo rows/totals diye jayen ge wohi chhapen ge, khaali period par
 * saaf "none in this period" likha aaye ga.
 *
 * data shape:
 * {
 *   type: "earnings" | "payout" | "tax",
 *   title, periodLabel, rangeStart, rangeEnd, generatedAt,
 *   provider: { name, addressLines: [], id, email },
 *   summary: {
 *     completedWashes, gross, commission, tips, providerEarnings,
 *     refundReversalTotal, refundCount, refundedToCustomers,
 *     adjustmentsNet, adjustmentCount, netEarnings,
 *     payoutsPaidTotal, payoutsPaidCount,
 *     payoutsPendingTotal, payoutsPendingCount, bankLabel,
 *   },
 *   rows: [{ date, serviceName, price, commissionRate,
 *            commissionAmount, tip, net }],
 *   refunds: [{ date, amount, reversalAmount, reason }],
 *   adjustments: [{ date, type, amount, reason }],
 *   payouts: [{ date, amount, status, bankLabel }],
 *   months: [{ label, washes, gross, commission, tips, net }],
 * }
 */

const asMoney = (amount) => Math.round((Number(amount) || 0) * 100) / 100;

export const formatMoney = (amount) => {
  const value = asMoney(amount);
  const sign = value < 0 ? "-" : "";
  return `${sign}£${Math.abs(value).toFixed(2)}`;
};

// Katauti wali raqam: zero par "-£0.00" nahi, saaf "£0.00".
const formatDeduction = (amount) =>
  asMoney(amount) ? `-${formatMoney(amount)}` : formatMoney(0);

const formatSignedMoney = (amount) => {
  const value = asMoney(amount);
  if (value > 0) return `+${formatMoney(value)}`;
  return formatMoney(value);
};

// Range ka hisaab UTC par hota hai (getWalletEarnings jaisa), is liye
// tareekhen bhi UTC mein chhapti hain taake server timezone se din na badle.
export const formatDate = (value) => {
  if (!value) return "-";
  const date = new Date(value);
  if (isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
};

const formatRate = (rate) => {
  const value = Number(rate);
  if (!Number.isFinite(value)) return "-";
  const pct = Math.round(value * 1000) / 10;
  return `${Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(1)}%`;
};

const INK = "#111111";
const MUTED = "#555555";
const LINE = "#d9d9d9";
const PANEL = "#f3f3f3";

export const renderStatementPdf = (data, outStream) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 48, bottom: 56, left: 48, right: 48 },
      bufferPages: true,
      info: {
        Title: `OWVO ${data.title}`,
        Author: "OWVO",
        Subject: `${data.title} — ${data.periodLabel}`,
      },
    });

    outStream.on("finish", resolve);
    outStream.on("error", reject);
    doc.on("error", reject);
    doc.pipe(outStream);

    const left = doc.page.margins.left;
    const right = doc.page.width - doc.page.margins.right;
    const width = right - left;
    const bottomLimit = () => doc.page.height - doc.page.margins.bottom;

    const ensureSpace = (needed) => {
      if (doc.y + needed > bottomLimit()) doc.addPage();
    };

    // ── Header ──────────────────────────────────────────────────────
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(24);
    doc.text("OWVO", left, 44, { width: 200 });
    doc.font("Helvetica").fontSize(9).fillColor(MUTED);
    doc.text("Provider statement", left, 74, { width: 200 });
    doc.text(`Generated ${formatDate(data.generatedAt)}`, right - 200, 50, {
      width: 200,
      align: "right",
    });
    doc.text("All amounts in GBP (£)", right - 200, 64, {
      width: 200,
      align: "right",
    });

    doc
      .moveTo(left, 96)
      .lineTo(right, 96)
      .lineWidth(2)
      .strokeColor(INK)
      .stroke();
    doc.y = 112;

    doc.fillColor(INK).font("Helvetica-Bold").fontSize(17);
    doc.text(data.title, left, doc.y, { width });
    doc.font("Helvetica").fontSize(10.5).fillColor(MUTED);
    doc.text(
      `${data.periodLabel}  ·  ${formatDate(data.rangeStart)} – ${formatDate(data.rangeEnd)}`,
      left,
      doc.y + 2,
      { width }
    );
    doc.moveDown(1.1);

    // ── Provider block ──────────────────────────────────────────────
    const provider = data.provider || {};
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(12);
    doc.text(provider.name || "Provider", left, doc.y, { width });
    doc.font("Helvetica").fontSize(10).fillColor(MUTED);
    for (const line of provider.addressLines || []) {
      if (line) doc.text(line, left, doc.y + 1, { width });
    }
    if (provider.email) doc.text(provider.email, left, doc.y + 1, { width });
    doc.text(`Provider ID: ${provider.id || "-"}`, left, doc.y + 1, { width });
    doc.moveDown(1.2);

    // ── Summary panel ───────────────────────────────────────────────
    const s = data.summary || {};
    const summaryLines = [
      ["Completed washes", String(s.completedWashes || 0)],
      ["Gross earnings (service prices)", formatMoney(s.gross)],
      ["OWVO commission", formatDeduction(s.commission)],
      ["Tips", formatMoney(s.tips)],
      [
        `Refunds (earning reversals${s.refundCount ? `, ${s.refundCount} refund${s.refundCount === 1 ? "" : "s"}` : ""})`,
        formatDeduction(s.refundReversalTotal),
      ],
      [
        `Adjustments${s.adjustmentCount ? ` (${s.adjustmentCount})` : ""}`,
        formatSignedMoney(s.adjustmentsNet || 0),
      ],
    ];

    const panelTop = doc.y;
    const lineH = 17;
    const panelH = summaryLines.length * lineH + 34;
    ensureSpace(panelH + 8);
    const top = doc.y;
    doc.rect(left, top, width, panelH).fill(PANEL);
    let y = top + 10;
    doc.fontSize(10.5);
    for (const [label, value] of summaryLines) {
      doc.font("Helvetica").fillColor(INK);
      doc.text(label, left + 14, y, { width: width - 150 });
      doc.font("Helvetica-Bold");
      doc.text(value, right - 136, y, { width: 122, align: "right" });
      y += lineH;
    }
    doc
      .moveTo(left + 14, y + 2)
      .lineTo(right - 14, y + 2)
      .lineWidth(0.7)
      .strokeColor(LINE)
      .stroke();
    y += 8;
    doc.font("Helvetica-Bold").fontSize(12).fillColor(INK);
    doc.text("Net earnings", left + 14, y, { width: width - 150 });
    doc.text(formatMoney(s.netEarnings), right - 136, y, {
      width: 122,
      align: "right",
    });
    doc.y = top + panelH + 14;

    // ── Payout info (har type par) ──────────────────────────────────
    doc.font("Helvetica-Bold").fontSize(11).fillColor(INK);
    doc.text("Payout information", left, doc.y, { width });
    doc.font("Helvetica").fontSize(10).fillColor(MUTED);
    const paidLine = s.payoutsPaidCount
      ? `Paid out in this period: ${formatMoney(s.payoutsPaidTotal)} (${s.payoutsPaidCount} payout${s.payoutsPaidCount === 1 ? "" : "s"})`
      : "Paid out in this period: £0.00 (no payouts)";
    doc.text(paidLine, left, doc.y + 2, { width });
    if (s.payoutsPendingCount) {
      doc.text(
        `Pending / processing: ${formatMoney(s.payoutsPendingTotal)} (${s.payoutsPendingCount} payout${s.payoutsPendingCount === 1 ? "" : "s"})`,
        left,
        doc.y + 1,
        { width }
      );
    }
    doc.text(
      `Default bank account: ${s.bankLabel || "No verified bank account on file"}`,
      left,
      doc.y + 1,
      { width }
    );
    doc.moveDown(1.2);

    // ── Table helper ────────────────────────────────────────────────
    const drawTable = ({ columns, rows, emptyText, footerRow }) => {
      const headerH = 22;
      const drawHeader = () => {
        ensureSpace(headerH + 24);
        const hy = doc.y;
        doc.rect(left, hy, width, headerH).fill(INK);
        let x = left;
        doc.font("Helvetica-Bold").fontSize(9).fillColor("#ffffff");
        for (const col of columns) {
          doc.text(col.label, x + 6, hy + 6, {
            width: col.width - 12,
            align: col.align || "left",
          });
          x += col.width;
        }
        doc.y = hy + headerH;
      };

      drawHeader();
      if (!rows.length) {
        doc.font("Helvetica").fontSize(10).fillColor(MUTED);
        doc.text(emptyText, left + 6, doc.y + 8, { width: width - 12 });
        doc.y += 30;
      }
      for (const row of rows) {
        doc.font("Helvetica").fontSize(9.5);
        const heights = columns.map((col, i) =>
          doc.heightOfString(String(row[i] ?? ""), {
            width: col.width - 12,
          })
        );
        const rowH = Math.max(...heights, 12) + 9;
        if (doc.y + rowH > bottomLimit()) {
          doc.addPage();
          drawHeader();
        }
        const ry = doc.y;
        let x = left;
        columns.forEach((col, i) => {
          doc
            .font(col.bold ? "Helvetica-Bold" : "Helvetica")
            .fillColor(INK)
            .fontSize(9.5);
          doc.text(String(row[i] ?? ""), x + 6, ry + 5, {
            width: col.width - 12,
            align: col.align || "left",
          });
          x += col.width;
        });
        doc
          .moveTo(left, ry + rowH)
          .lineTo(right, ry + rowH)
          .lineWidth(0.5)
          .strokeColor(LINE)
          .stroke();
        doc.y = ry + rowH;
      }
      if (footerRow) {
        if (doc.y + 26 > bottomLimit()) doc.addPage();
        const fy = doc.y;
        doc.rect(left, fy, width, 24).fill(PANEL);
        let x = left;
        columns.forEach((col, i) => {
          doc.font("Helvetica-Bold").fontSize(9.5).fillColor(INK);
          doc.text(String(footerRow[i] ?? ""), x + 6, fy + 7, {
            width: col.width - 12,
            align: col.align || "left",
          });
          x += col.width;
        });
        doc.y = fy + 24;
      }
      doc.moveDown(1);
    };

    const sectionTitle = (text) => {
      ensureSpace(40);
      doc.font("Helvetica-Bold").fontSize(12).fillColor(INK);
      doc.text(text, left, doc.y, { width });
      doc.moveDown(0.45);
    };

    // ── Type-specific body ──────────────────────────────────────────
    if (data.type === "payout") {
      sectionTitle("Payouts in this period");
      drawTable({
        columns: [
          { label: "Date", width: 86 },
          { label: "Amount", width: 84, align: "right", bold: true },
          { label: "Status", width: 96 },
          { label: "Bank account", width: width - 266 },
        ],
        rows: (data.payouts || []).map((p) => [
          formatDate(p.date),
          formatMoney(p.amount),
          p.status || "-",
          p.bankLabel || "Bank details not recorded",
        ]),
        emptyText: "No payouts in this period.",
        footerRow: [
          "Total paid",
          formatMoney(s.payoutsPaidTotal),
          "",
          s.payoutsPendingCount
            ? `Pending / processing: ${formatMoney(s.payoutsPendingTotal)}`
            : "",
        ],
      });
    } else if (data.type === "tax") {
      sectionTitle("Monthly summary");
      drawTable({
        columns: [
          { label: "Month", width: 104 },
          { label: "Washes", width: 58, align: "right" },
          { label: "Gross", width: 80, align: "right" },
          { label: "Commission", width: 92, align: "right" },
          { label: "Tips", width: 72, align: "right" },
          { label: "Net", width: width - 406, align: "right", bold: true },
        ],
        rows: (data.months || []).map((m) => [
          m.label,
          String(m.washes || 0),
          formatMoney(m.gross),
          formatDeduction(m.commission),
          formatMoney(m.tips),
          formatMoney(m.net),
        ]),
        emptyText: "No completed washes in this period.",
        footerRow: [
          "Total",
          String(s.completedWashes || 0),
          formatMoney(s.gross),
          formatDeduction(s.commission),
          formatMoney(s.tips),
          formatMoney(
            asMoney(s.gross) - asMoney(s.commission) + asMoney(s.tips)
          ),
        ],
      });
      doc.font("Helvetica").fontSize(9).fillColor(MUTED);
      doc.text(
        "Monthly net is earnings after commission, plus tips, for washes completed in that month. " +
          "Refunds and adjustments for the whole period are shown in the summary above; " +
          "net earnings there is the final figure after those items.",
        left,
        doc.y,
        { width }
      );
      doc.moveDown(1);
    } else {
      sectionTitle("Completed washes");
      drawTable({
        columns: [
          { label: "Date", width: 76 },
          { label: "Service", width: 128 },
          { label: "Price", width: 62, align: "right" },
          { label: "Commission", width: 104, align: "right" },
          { label: "Tip", width: 52, align: "right" },
          { label: "Net", width: width - 422, align: "right", bold: true },
        ],
        rows: (data.rows || []).map((r) => [
          formatDate(r.date),
          r.serviceName || "Service",
          formatMoney(r.price),
          `${formatRate(r.commissionRate)} · ${formatDeduction(r.commissionAmount)}`,
          formatMoney(r.tip),
          formatMoney(r.net),
        ]),
        emptyText: "No completed washes in this period.",
        footerRow: [
          "Total",
          `${s.completedWashes || 0} wash${s.completedWashes === 1 ? "" : "es"}`,
          formatMoney(s.gross),
          formatDeduction(s.commission),
          formatMoney(s.tips),
          formatMoney(
            asMoney(s.gross) - asMoney(s.commission) + asMoney(s.tips)
          ),
        ],
      });
      doc.font("Helvetica").fontSize(9).fillColor(MUTED);
      doc.text(
        "Net per wash is your earning after commission, plus any tip. " +
          "Commission rate shown is the rate stamped on each booking when it completed.",
        left,
        doc.y,
        { width }
      );
      doc.moveDown(1);
    }

    // ── Refunds / adjustments detail (jab asal records hon) ─────────
    if ((data.refunds || []).length) {
      sectionTitle("Refunds in this period");
      drawTable({
        columns: [
          { label: "Date", width: 86 },
          { label: "Refunded to customer", width: 130, align: "right" },
          { label: "Deducted from earnings", width: 140, align: "right", bold: true },
          { label: "Reason", width: width - 356 },
        ],
        rows: data.refunds.map((r) => [
          formatDate(r.date),
          formatMoney(r.amount),
          formatDeduction(r.reversalAmount),
          r.reason || "-",
        ]),
        emptyText: "No refunds in this period.",
      });
    }

    if ((data.adjustments || []).length) {
      sectionTitle("Adjustments in this period");
      drawTable({
        columns: [
          { label: "Date", width: 86 },
          { label: "Type", width: 90 },
          { label: "Amount", width: 84, align: "right", bold: true },
          { label: "Reason", width: width - 260 },
        ],
        rows: data.adjustments.map((a) => [
          formatDate(a.date),
          a.type === "deduction" ? "Deduction" : "Bonus",
          a.type === "deduction"
            ? formatDeduction(a.amount)
            : formatMoney(a.amount),
          a.reason || "-",
        ]),
        emptyText: "No adjustments in this period.",
      });
    }

    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED);
    doc.text(
      "This statement is generated from your OWVO account records. " +
        "If anything looks incorrect, contact OWVO support.",
      left,
      doc.y + 4,
      { width }
    );

    // ── Footer har page par ─────────────────────────────────────────
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(range.start + i);
      // Footer bottom margin (56) ke andar likha jata hai. Margin
      // waisa hi rakha jaye to PDFKit har footer text par naya
      // khaali page jod deta hai (1 page ka statement 3 pages ban
      // jata tha). Footer likhne ke liye bottom margin zero kar
      // dein aur lineBreak band rakhen — phir koi naya page nahi
      // banta.
      doc.page.margins.bottom = 0;
      doc.font("Helvetica").fontSize(8).fillColor(MUTED);
      doc.text(
        `OWVO · ${data.title} · ${provider.name || "Provider"}`,
        left,
        doc.page.height - 38,
        { width: width - 90, lineBreak: false }
      );
      doc.text(`Page ${i + 1} of ${range.count}`, right - 90, doc.page.height - 38, {
        width: 90,
        align: "right",
        lineBreak: false,
      });
    }

    doc.end();
  });
