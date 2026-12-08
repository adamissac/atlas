import jobs from "./jobs.mjs";
import vendor from "./vendor.mjs";
import invoices from "./invoices.mjs";
import crm from "./crm.mjs";
import grant from "./grant.mjs";
import admin from "./admin.mjs";

export const FAMILY_LIST = [jobs, vendor, invoices, crm, grant, admin];
export const FAMILY = Object.fromEntries(FAMILY_LIST.map((f) => [f.name, f]));
