import type { ProjectStatus } from "./format";

export type Role = "owner" | "crew" | "client" | "sub" | "pending";

export type Profile = {
  id: string;
  email: string;
  full_name: string | null;
  role: Role;
  client_id: string | null;
  sub_id?: string | null;
};

export type Client = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
};

export type Contact = {
  id: string;
  client_id: string;
  name: string;
  title: string | null;
  email: string | null;
  phone: string | null;
};

export type Project = {
  id: string;
  number: number;
  name: string;
  client_id: string | null;
  address: string | null;
  property_owner?: string | null;
  signing_company?: string | null;
  signing_company_license?: string | null;
  legal_description?: string | null;
  status: ProjectStatus;
  contract_type: "fixed_price" | "cost_plus";
  tax_rate: number;
  start_date: string | null;
  target_date: string | null;
  /** Substantial completion: the day the subs' one-year warranty started. */
  warranty_start?: string | null;
  /** Typed end of the subs' warranty; blank = one year. */
  warranty_end?: string | null;
  contract_price: number | null;
  signed_estimate_id: string | null;
  notes: string | null;
  created_at: string;
  square_feet: number | null;
  units: number | null;
  project_type: string | null;
  lender: string | null;
  use_for_pricing: boolean;
  pricing_basis: "actual" | "budget";
};

export type CostCode = { id: string; code: string; name: string; sort: number };
export type CostType = { id: string; name: string; sort: number };

export type CatalogItem = {
  id: string;
  cost_code_id: string | null;
  cost_type_id: string | null;
  name: string;
  description: string | null;
  unit: string;
  unit_cost: number;
  markup_pct: number;
  taxable: boolean;
  active: boolean;
};

export type EstimateStatus = "draft" | "sent" | "viewed" | "signed" | "declined";

export type Estimate = {
  id: string;
  project_id: string;
  version: number;
  title: string;
  status: EstimateStatus;
  scope: string | null;
  terms: string | null;
  sent_at: string | null;
  viewed_at: string | null;
  signed_at: string | null;
  declined_at: string | null;
  decline_reason: string | null;
  created_at: string;
};

export type EstimateLine = {
  id: string;
  estimate_id: string;
  sort: number;
  group_name: string | null;
  catalog_item_id: string | null;
  cost_code_id: string | null;
  cost_type_id: string | null;
  name: string;
  description: string | null;
  quantity: number;
  unit: string;
  unit_cost: number;
  markup_pct: number;
  taxable: boolean;
  is_optional: boolean;
  is_selected: boolean;
  is_allowance: boolean;
};

export type BudgetLine = {
  id: string;
  project_id: string;
  cost_code_id: string | null;
  cost_type_id: string | null;
  name: string;
  budgeted_cost: number;
  price: number;
  is_allowance: boolean;
};

/** What get_client_estimate() returns: prices only, never costs or markup. */
export type ClientEstimate = {
  id: string;
  title: string;
  version: number;
  status: EstimateStatus;
  scope: string | null;
  terms: string | null;
  sent_at: string | null;
  signed_at: string | null;
  project: { id: string; name: string; address: string | null; tax_rate: number };
  client: { name: string; email: string | null } | null;
  lines: {
    id: string;
    group_name: string | null;
    name: string;
    description: string | null;
    quantity: number;
    unit: string;
    price: number;
    taxable: boolean;
    is_optional: boolean;
    is_selected: boolean;
    is_allowance: boolean;
  }[];
  signature: {
    signer_name: string;
    signed_at: string;
    total: number;
    signed_in_person: boolean;
  } | null;
};

export type CompanySettings = {
  name: string;
  briefing_on?: boolean;
  weather_place?: string | null;
  weather_lat?: number | null;
  weather_lon?: number | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  license_no: string | null;
  default_markup_pct: number;
  default_tax_rate: number;
  default_terms: string;
  payment_instructions?: string | null;
  require_waiver?: boolean;
  require_paperwork?: boolean;
  email_subs?: boolean;
  reminder_emails?: boolean;
  require_signed_contract?: boolean;
  require_pay_waivers?: boolean;
  subcontract_terms?: string;
  waiver_conditional_text?: string;
  waiver_unconditional_text?: string;
  waiver_final_conditional_text?: string;
  waiver_final_unconditional_text?: string;
  supplier_waiver_min?: number;
  retainage_enabled?: boolean;
  client_features?: boolean;
  owner_contract_terms?: string;
};
