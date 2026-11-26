// Staff leave records now live in StaffLeave.xlsx (OneDrive) and are loaded through the
// Power Automate flow, so none are kept in this public file. Holidays below are a fallback
// for when the Excel file can't be reached.
window.SEED_LEAVES = [
].map(([id, name, dept, from, to, approved, uid]) => ({ id, name, dept, from, to, approved, uid }));

// Company-wide public holidays. tentative: true = date may move (moon sighting).
window.HOLIDAY_LIST = [
  { date: "2026-01-01", name: "New Year" },
  { date: "2026-03-20", name: "Eid al-Fitr" },
  { date: "2026-05-26", name: "Eid al-Adha" },
  { date: "2026-10-20", name: "Dussehra" },
  { date: "2026-11-09", name: "Diwali" },
  { date: "2026-11-10", name: "Diwali" },
  { date: "2026-12-02", name: "National Day" },
  { date: "2027-01-01", name: "New Year" },
  { date: "2027-03-09", name: "Eid al-Fitr", tentative: true },
  { date: "2027-05-17", name: "Eid al-Adha", tentative: true },
  { date: "2027-10-09", name: "Dussehra" },
  { date: "2027-10-29", name: "Diwali" },
  { date: "2027-10-30", name: "Diwali" },
  { date: "2027-12-02", name: "National Day" }
];
