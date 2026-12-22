// State Laboratory Licensure Registry seed data.
//
// Per-state reference catalog of laboratory licensure requirements beyond
// the federal CLIA certificate. Surfaced in VeritaLab > State Registry
// (parking-lot #22 Phase 2). Lab opens the registry, finds their state,
// sees the additional obligation (or confirms CLIA-only).
//
// Field semantics (mirrors the state_lab_licensure_registry table):
//
//   state_code           USPS two-letter postal code (CA, NY, DC).
//   state_name           Display name.
//   licensure_required   'yes'      = state requires its own license on top
//                                     of CLIA.
//                        'no'       = CLIA alone is sufficient.
//                        'exempt'   = CLIA-exempt state where the state
//                                     license substitutes for CLIA entirely
//                                     (NY and WA are the historical CMS
//                                     exempt-state designations).
//                        'limited'  = a state requirement applies to some
//                                     laboratories only, or is narrower than a
//                                     license; the notes say which (2026-12-22).
//                        'unknown'  = needs operator verification before
//                                     a lab acts on this row.
//   authority_name       Regulatory agency that administers the license.
//   authority_url        Agency website (canonical, public).
//   application_form_*   Application packet pointer when licensure='yes'.
//   fee_description      Free-text description of the fee scheme; not
//                        rendered as a parsed currency value.
//   renewal_cadence      'annual' | 'biennial' | 'triennial' | 'other'.
//   notes                Caveats. Anything that needs the director's eye.
//   source_citation      The URL or document the row was authored from.
//   last_verified        ISO date string (YYYY-MM-DD) of authoring or null.
//
// EDITORIAL DISCIPLINE: rows are authored conservatively. When a state's
// licensure scheme is uncertain, the row uses licensure_required='unknown'
// with a verify-with-agency note, rather than fabricating a 'no' or 'yes'.
// Per CLAUDE.md section 9 (Reasoning Standards), the agent does not
// invent regulatory citations. The operator's editorial spot-check is the
// gate before this data is treated as canonical.

export interface StateRegistryRow {
  state_code: string;
  state_name: string;
  licensure_required: 'yes' | 'no' | 'exempt' | 'limited' | 'unknown';
  authority_name: string | null;
  authority_url: string | null;
  application_form_name: string | null;
  application_form_url: string | null;
  fee_description: string | null;
  renewal_cadence: 'annual' | 'biennial' | 'triennial' | 'other' | null;
  notes: string | null;
  source_citation: string | null;
  last_verified: string | null;
}

const TODAY = '2026-05-28';

// CMS exempt states (state license substitutes for CLIA). Only NY and WA
// hold this designation historically (42 CFR 493.551 exempt-state list).
const EXEMPT_NOTE = 'CMS-recognized exempt state per 42 CFR 493.551: the state license substitutes for the federal CLIA certificate.';

// Note shown on every CLIA-only row so the lab understands the default.
const CLIA_ONLY_NOTE = 'No separate state laboratory license is required. The federal CLIA certificate from CMS is the operating credential. Confirm with the state regulatory agency at lab startup or before scope expansion.';

// States that license laboratory PERSONNEL say so in their own rows (re-verified 2026-12-22; Georgia repealed its personnel
// licensing with its laboratory licensure in 2021).
// Rows re-verified against authoritative sources on 2026-07-11 (the Florida
// facility-licensure repeal and the personnel-license states).
const VERIFIED_2026_07_11 = '2026-07-11';


const CLIA_SOURCE = '42 CFR Part 493 (Clinical Laboratory Improvement Amendments of 1988); CMS State Agency Operating Manual.';

const VERIFIED_2026_12_22 = '2026-12-22';
/** A row re-verified on 2026-12-22, with empty fields left null. */
const row = (r: Partial<StateRegistryRow> & Pick<StateRegistryRow, 'state_code' | 'state_name' | 'licensure_required'>): StateRegistryRow => ({
  authority_name: null, authority_url: null, application_form_name: null, application_form_url: null, fee_description: null,
  renewal_cadence: null, notes: null, source_citation: null, last_verified: VERIFIED_2026_12_22, ...r,
});

// ── State data ───────────────────────────────────────────────────────────
// High-confidence rows (licensure_required='yes' or 'exempt') are authored
// from the operator's regulatory baseline. Authority URLs are intentionally
// omitted (set to null) when the agency's website root is not stable; the
// authority_name is sufficient to locate the agency. Operator can add URLs
// during the editorial pass.

export const STATE_REGISTRY_SEED: StateRegistryRow[] = [
  // ── States with explicit clinical laboratory licensure beyond CLIA ──

  {
    state_code: 'CA',
    state_name: 'California',
    licensure_required: 'yes',
    authority_name: 'California Department of Public Health, Laboratory Field Services (CDPH LFS)',
    authority_url: null,
    application_form_name: 'Clinical Laboratory License Application',
    application_form_url: null,
    fee_description: 'Annual license fee scaled by laboratory scope; consult CDPH LFS for current schedule.',
    renewal_cadence: 'annual',
    notes: 'California separately licenses both the clinical laboratory and the testing personnel (CLS, MLT, CGMBS). Personnel licensure is enforced; a CLIA certificate alone does not authorize testing.',
    source_citation: 'California Business and Professions Code Division 2, Chapter 3 (Clinical Laboratory Technology); CDPH LFS guidance.',
    last_verified: TODAY,
  },
  {
    state_code: 'FL',
    state_name: 'Florida',
    licensure_required: 'no',
    authority_name: null,
    authority_url: null,
    application_form_name: null,
    application_form_url: null,
    fee_description: null,
    renewal_cadence: null,
    notes: 'Florida repealed clinical laboratory FACILITY licensure effective July 1, 2018 (SB 622 repealed Fla. Stat. Ch. 483 Part I); the facility now operates on the federal CLIA certificate. Florida still licenses individual laboratory PERSONNEL who perform or report results, under Fla. Stat. Ch. 483 Part III (Florida Board of Clinical Laboratory Personnel, Ch. 64B3 F.A.C.). Verify current personnel-license categories with the Board.',
    source_citation: 'SB 622 (2018) repealed Fla. Stat. Ch. 483 Part I (facility licensure); personnel licensure remains under Fla. Stat. Ch. 483 Part III (Florida Board of Clinical Laboratory Personnel).',
    last_verified: VERIFIED_2026_07_11,
  },
  {
    state_code: 'MA',
    state_name: 'Massachusetts',
    licensure_required: 'yes',
    authority_name: 'Massachusetts Department of Public Health, Division of Health Care Facility Licensure and Certification',
    authority_url: null,
    application_form_name: 'Clinical Laboratory License Application',
    application_form_url: null,
    fee_description: 'Biennial license fee; consult DPH for current schedule.',
    renewal_cadence: 'biennial',
    notes: 'Massachusetts requires a state clinical laboratory license in addition to CLIA. Personnel licensure is separate where applicable.',
    source_citation: '105 CMR 180 (Clinical Laboratories); Massachusetts General Laws Chapter 111D.',
    last_verified: TODAY,
  },
  {
    state_code: 'MD',
    state_name: 'Maryland',
    licensure_required: 'yes',
    authority_name: 'Maryland Department of Health, Office of Health Care Quality (OHCQ), Laboratory Licensing and Certification Program',
    authority_url: null,
    application_form_name: 'Medical Laboratory Permit Application',
    application_form_url: null,
    fee_description: 'Annual license fee; consult OHCQ for current schedule.',
    renewal_cadence: 'annual',
    notes: 'Maryland separately licenses the laboratory and the technical personnel. Test menu approval is part of the application.',
    source_citation: 'Maryland Code of Regulations COMAR 10.10 (Laboratories).',
    last_verified: TODAY,
  },
  {
    state_code: 'NJ',
    state_name: 'New Jersey',
    licensure_required: 'yes',
    authority_name: 'New Jersey Department of Health, Clinical Laboratory Improvement Service (CLIS)',
    authority_url: null,
    application_form_name: 'Clinical Laboratory License Application',
    application_form_url: null,
    fee_description: 'Annual license fee; consult CLIS for current schedule.',
    renewal_cadence: 'annual',
    notes: 'New Jersey requires a state clinical laboratory license in addition to CLIA. CLIS administers both inspections and personnel review.',
    source_citation: 'New Jersey Administrative Code N.J.A.C. 8:44 (Clinical Laboratories).',
    last_verified: TODAY,
  },
  {
    state_code: 'NY',
    state_name: 'New York',
    licensure_required: 'exempt',
    authority_name: 'New York State Department of Health, Clinical Laboratory Evaluation Program (CLEP)',
    authority_url: null,
    application_form_name: 'New York State Clinical Laboratory Permit Application',
    application_form_url: null,
    fee_description: 'Annual permit fee scaled by lab scope; consult CLEP for current schedule. Pathologist or doctoral lab director credential required.',
    renewal_cadence: 'annual',
    notes: `${EXEMPT_NOTE} New York runs its own inspection program (CLEP). PT proficiency goes through the NYS PT program. Test menu and method validation reviewed at permit issuance and at scope changes.`,
    source_citation: 'New York Public Health Law Article 5, Title V; 10 NYCRR Part 58.',
    last_verified: TODAY,
  },
  {
    state_code: 'OR',
    state_name: 'Oregon',
    licensure_required: 'yes',
    authority_name: 'Oregon Health Authority, Public Health Division, Clinical Laboratory Section',
    authority_url: null,
    application_form_name: 'Clinical Laboratory License Application',
    application_form_url: null,
    fee_description: 'Annual license fee; consult OHA for current schedule.',
    renewal_cadence: 'annual',
    notes: 'Oregon licenses the clinical laboratory in addition to CLIA. Personnel requirements are separate where applicable.',
    source_citation: 'Oregon Revised Statutes ORS 438; Oregon Administrative Rules OAR 333-024.',
    last_verified: TODAY,
  },
  {
    state_code: 'PA',
    state_name: 'Pennsylvania',
    licensure_required: 'yes',
    authority_name: 'Pennsylvania Department of Health, Bureau of Laboratories',
    authority_url: null,
    application_form_name: 'Clinical Laboratory Permit Application',
    application_form_url: null,
    fee_description: 'Annual permit fee; consult Bureau of Laboratories for current schedule.',
    renewal_cadence: 'annual',
    notes: 'Pennsylvania requires a state clinical laboratory permit in addition to CLIA.',
    source_citation: '28 Pa. Code Chapter 5 (Clinical Laboratory Act).',
    last_verified: TODAY,
  },
  {
    state_code: 'RI',
    state_name: 'Rhode Island',
    licensure_required: 'yes',
    authority_name: 'Rhode Island Department of Health, Center for Health Facilities Regulation',
    authority_url: null,
    application_form_name: 'Clinical Laboratory License Application',
    application_form_url: null,
    fee_description: 'Annual license fee; consult RIDOH for current schedule.',
    renewal_cadence: 'annual',
    notes: 'Rhode Island requires a state clinical laboratory license in addition to CLIA.',
    source_citation: 'Rhode Island General Laws Chapter 23-16.2; 216 RICR 60-05-7.',
    last_verified: TODAY,
  },
  {
    state_code: 'WA',
    state_name: 'Washington',
    licensure_required: 'exempt',
    authority_name: 'Washington State Department of Health, Office of Laboratory Quality Assurance, Medical Test Site (MTS) program',
    authority_url: null,
    application_form_name: 'Medical Test Site License Application',
    application_form_url: null,
    fee_description: 'Biennial license fee scaled by test categories; consult DOH OLQA for current schedule.',
    renewal_cadence: 'biennial',
    notes: `${EXEMPT_NOTE} Washington's Medical Test Site (MTS) license is the state's equivalent of the CLIA certificate. State proficiency testing requirements apply.`,
    source_citation: 'Washington Administrative Code WAC 246-338; Revised Code of Washington RCW 70.42.',
    last_verified: TODAY,
  },

  // ── Re-verified 2026-12-22 (Lifepoint's report that VeritaLab said Tennessee needs no state license) ──
  // Every row below was checked against the state's statute or rule, or the agency's own page; the bulk CLIA-only list it
  // replaces had never been checked state by state. 'limited' means a state requirement applies to some laboratories only
  // (or is narrower than a license); the notes say which.
  row({
    state_code: 'AL', state_name: 'Alabama', licensure_required: 'limited',
    authority_name: 'Alabama Department of Public Health (ADPH), Bureau of Health Provider Standards',
    authority_url: 'https://www.alabamapublichealth.gov/providerstandards/clia.html',
    fee_description: 'Set by statute; confirm the current amount and renewal with ADPH.',
    notes: 'Alabama licenses independent clinical laboratories, including laboratories doing only waived testing, and has enforced it since October 1, 2020. A hospital laboratory needs the license only if it accepts reference work from sources outside the hospital. Alabama does not license laboratory personnel.',
    source_citation: 'Ala. Code § 22-21-20 et seq.; Ala. Admin. Code ch. 420-5-8.',
  }),
  row({
    state_code: 'AZ', state_name: 'Arizona', licensure_required: 'unknown',
    authority_name: 'Arizona Department of Health Services (ADHS), Bureau of State Laboratory Services',
    authority_url: 'https://www.azdhs.gov/preparedness/state-laboratory/lab-licensure-certification/index.php',
    notes: 'Arizona statute still provides for a two-year state clinical laboratory license, but ADHS appears to run only federal CLIA certification for clinical laboratories; its state licensure program covers environmental laboratories. Confirm with ADHS whether a state clinical laboratory license is currently issued. Arizona does not license laboratory personnel.',
    source_citation: 'A.R.S. §§ 36-462, 36-463, 36-463.01; A.A.C. R9-14-701.',
  }),
  row({
    state_code: 'CT', state_name: 'Connecticut', licensure_required: 'yes',
    authority_name: 'Connecticut Department of Public Health, Facility Licensing and Investigations Section (FLIS)',
    authority_url: 'https://portal.ct.gov/dph/facility-licensing--investigations/flis-applications--licensing',
    fee_description: '$200; the license runs at least 24 months.',
    renewal_cadence: 'biennial',
    notes: 'Every clinical laboratory needs a Connecticut license, hospital laboratories included. Exempt: federal laboratories, research-only and forensic-only laboratories, and laboratories whose tests are exempt for CLIA purposes (confirm with DPH whether that covers waived testing). Connecticut does not license laboratory personnel.',
    source_citation: 'C.G.S. § 19a-565 (formerly § 19a-30); Regs. Conn. State Agencies §§ 19a-36-D20 to 19a-36-D38.',
  }),
  row({
    state_code: 'DC', state_name: 'District of Columbia', licensure_required: 'yes',
    authority_name: 'DC Health (District of Columbia Department of Health)',
    fee_description: 'Two-year license; fee set by the Mayor.',
    renewal_cadence: 'biennial',
    notes: 'The District licenses every clinical laboratory, hospital laboratories included, and laboratories outside the District that test District specimens (out-of-District approvals are numbered HFD-OS). DC Health\'s laboratory page describes only CLIA, so confirm the current application with DC Health. The District repealed its laboratory personnel licensing in July 2024 (D.C. Law 25-191).',
    source_citation: 'D.C. Code §§ 44-201(3), 44-202.',
  }),
  row({
    state_code: 'HI', state_name: 'Hawaii', licensure_required: 'yes',
    authority_name: 'Hawaii Department of Health, Office of Health Care Assurance (laboratories); State Laboratories Division (personnel)',
    authority_url: 'https://health.hawaii.gov/ohca/home/medicare-section/clia/',
    fee_description: 'Permit or license for up to 24 months; fee schedule in HAR ch. 11-103.',
    renewal_cadence: 'other',
    notes: 'Hawaii requires a state permit (Class I or II) or license to operate a clinical laboratory; hospital laboratories are not exempt, qualifying physician office laboratories are. Hawaii also licenses laboratory directors and personnel (medical technologists, specialists, MLTs, cytotechnologists) through the State Laboratories Division.',
    source_citation: 'HRS §§ 321-11, 321-13 to 321-15; HAR ch. 11-110.1.',
  }),
  row({
    state_code: 'ID', state_name: 'Idaho', licensure_required: 'yes',
    authority_name: 'Idaho Department of Health and Welfare, Bureau of Laboratories, Laboratory Improvement Section',
    authority_url: 'https://healthandwelfare.idaho.gov/providers/idaho-laboratories-and-testing/clinical-lab-certification',
    fee_description: 'No fee in the rule.',
    renewal_cadence: 'biennial',
    notes: 'Idaho requires every clinical laboratory, hospital laboratories included, to register with the Department before accepting specimens, and to re-register every two years. It is a registration, not a license. The rule text confirmed is the July 1, 2024 version; confirm it is current with the Department. Idaho does not license laboratory personnel.',
    source_citation: 'IDAPA 16.02.06.100; Idaho Code § 56-1003.',
  }),
  row({
    state_code: 'IL', state_name: 'Illinois', licensure_required: 'unknown',
    authority_name: 'Illinois Department of Public Health (IDPH)',
    notes: 'The Illinois rule says laboratories in the state need an IDPH license, while the Act defines a laboratory by its CLIA certificate, and no current state application or fee was found; a rewrite of the rule is pending. Confirm with IDPH whether a state license is currently issued. Illinois does not license laboratory personnel.',
    source_citation: '210 ILCS 25; 77 Ill. Adm. Code 450.30.',
  }),
  row({
    state_code: 'KS', state_name: 'Kansas', licensure_required: 'no',
    authority_name: 'Kansas Department of Health and Environment (KDHE)',
    authority_url: 'https://www.kdhe.ks.gov/1114',
    notes: CLIA_ONLY_NOTE + ' KDHE approval is needed only for non-medical drugs-of-abuse testing (K.S.A. 65-1,108; K.A.R. 28-33-12).',
    source_citation: CLIA_SOURCE,
  }),
  row({
    state_code: 'KY', state_name: 'Kentucky', licensure_required: 'limited',
    authority_name: 'Kentucky Cabinet for Health and Family Services, Office of Inspector General',
    fee_description: '$155 initial, $80 renewal.',
    renewal_cadence: 'annual',
    notes: 'Kentucky licenses medical laboratories, mainly independent laboratories, by the calendar year. Laboratories operated by hospitals licensed by the Cabinet are exempt (KRS 333.040(3)), as are physicians testing their own patients (unless they take referred work), federal laboratories and research laboratories. Kentucky does not license laboratory personnel.',
    source_citation: 'KRS 333.030, 333.040, 333.070; 902 KAR 11:010.',
  }),
  row({
    state_code: 'ME', state_name: 'Maine', licensure_required: 'limited',
    authority_name: 'Maine Department of Health and Human Services, Division of Licensing and Regulatory Services',
    fee_description: 'Renewal $200 plus $60 for each additional category.',
    renewal_cadence: 'triennial',
    notes: 'Maine licenses medical laboratories outside hospitals. Laboratories operated in a hospital licensed by the State are exempt (22 M.R.S. § 2013-A(1)(B)); physician laboratories testing their own patients are wholly or partly exempt, mutual-use laboratories are not. Maine does not license laboratory personnel.',
    source_citation: '22 M.R.S. §§ 2013-A, 2015, 2017; 10-144 C.M.R. ch. 256.',
  }),
  row({
    state_code: 'NH', state_name: 'New Hampshire', licensure_required: 'limited',
    authority_name: 'New Hampshire Department of Health and Human Services, Health Facilities Administration',
    authority_url: 'https://www.dhhs.nh.gov/doing-business-dhhs/licensing-certification/health-facilities-administration',
    fee_description: '$150 for each testing category.',
    renewal_cadence: 'annual',
    notes: 'New Hampshire licenses laboratories and collection stations outside hospitals. A laboratory owned and run by a hospital on the licensed hospital premises is exempt, as are physician offices. New Hampshire does not license laboratory personnel.',
    source_citation: 'RSA 151:2, I(c) and II(e); RSA 151:5, XXIII; N.H. Admin. R. He-P 808.',
  }),
  row({
    state_code: 'NM', state_name: 'New Mexico', licensure_required: 'unknown',
    authority_name: 'New Mexico Health Care Authority, Division of Health Improvement (CLIA)',
    authority_url: 'https://www.hca.nm.gov/clinical-laboratory-improvement-act/',
    notes: 'No New Mexico statute or rule requiring a state clinical laboratory license was found, and the agency\'s page describes only CLIA, but no state statement says none is required. Confirm with the Health Care Authority.',
    source_citation: CLIA_SOURCE,
  }),
  row({
    state_code: 'NV', state_name: 'Nevada', licensure_required: 'yes',
    authority_name: 'Nevada Division of Health Care Quality and Compliance (HCQC)',
    authority_url: 'https://www.hcqc.nv.gov/regulatory/medical-laboratories-and-personnel',
    fee_description: 'By annual test volume (from July 1, 2026): initial $1,177, $3,210 or $4,280; renewal $856, $2,675 or $3,745, for under 25,000, 25,000 to 100,000, and 100,000 or more tests.',
    renewal_cadence: 'biennial',
    notes: 'Nevada licenses every medical laboratory, hospital laboratories included. Exempt: school and research laboratories, federal and State Department of Agriculture laboratories, and law enforcement forensic laboratories; physician office laboratories register instead. The license becomes void 30 days after a change of director, owner or location. Nevada also licenses laboratory directors and personnel (NRS 652.125).',
    source_citation: 'NRS 652.071, 652.072, 652.080, 652.125; NAC ch. 652.',
  }),
  row({
    state_code: 'TN', state_name: 'Tennessee', licensure_required: 'yes',
    authority_name: 'Tennessee Department of Health, Medical Laboratory Board',
    application_form_name: 'Application for a License to Operate a Medical Laboratory (PH-1020)',
    application_form_url: 'https://www.tn.gov/content/dam/tn/health/documents/Application_for_a_License_to_Operate_a_Medical_Laboratory_(PH-1020).pdf',
    fee_description: 'Initial $1,000 plus a $5 regulatory fee; renewal $1,000; $500 penalty for late renewal (form PH-1020).',
    notes: 'Tennessee requires a license from the Medical Laboratory Board to operate a medical laboratory, one for each location. The application asks for the chief executive officer when the laboratory is inside a licensed health care facility, and a 2025 amendment names rural hospital-based laboratories. Confirm the exemptions (Tenn. Code Ann. § 68-29-104) and the renewal cadence with the Board. Tennessee also licenses laboratory personnel: directors, supervisors, technologists and technicians (§ 68-29-117).',
    source_citation: 'Tenn. Code Ann. §§ 68-29-111, 68-29-117; Public Chapter 1046 (2025); Medical Laboratory Board form PH-1020.',
  }),
  row({
    state_code: 'TX', state_name: 'Texas', licensure_required: 'no',
    authority_name: 'Texas Health and Human Services Commission (HHSC)',
    notes: CLIA_ONLY_NOTE + ' HHSC states that laboratories are not state licensed. Texas does not license laboratory personnel.',
    source_citation: CLIA_SOURCE,
  }),
  row({
    state_code: 'UT', state_name: 'Utah', licensure_required: 'limited',
    authority_name: 'Utah Department of Health and Human Services, Utah Public Health Laboratory',
    authority_url: 'https://uphl.utah.gov/certifications/clinical-laboratory-certification',
    notes: 'Utah rule requires every laboratory, hospital laboratories included, to be approved by the Department for each specialty it tests in. Approval rests on the CLIA certificate, the laboratory\'s location, director and CLIA number, and passing proficiency testing; no separate application or fee was found. Utah does not license laboratory personnel.',
    source_citation: 'Utah Admin. Code R444-1-1, R444-1-3, R444-1-4; Utah Code § 26B-1-202.',
  }),
  row({
    state_code: 'WV', state_name: 'West Virginia', licensure_required: 'limited',
    authority_name: 'West Virginia Office of Laboratory Services (OLS)',
    authority_url: 'https://dhhr.wv.gov/ols/regulatory/',
    renewal_cadence: 'annual',
    notes: 'West Virginia\'s general laboratory license exempts laboratories accredited by CAP, The Joint Commission or AOA, or certified by Medicare, and the state runs no program for it. Separate state approval is required for on-site HIV testing on West Virginia patients (64CSR64) and for prenatal syphilis serology (64CSR6), both annual. West Virginia also licenses laboratory personnel doing moderate and high complexity testing (64CSR57, annual).',
    source_citation: 'W. Va. Code §§ 16-5J-3, 16-3C, 16-4A; 64CSR6, 64CSR57, 64CSR64.',
  }),

  // ── CLIA-only jurisdictions, each checked against the state agency's page on 2026-12-22 ──
  ...([
    ['AK', 'Alaska', 'https://health.alaska.gov/en/resources/state-laboratories-clinical-laboratory-improvement-amendments/', ''],
    ['AR', 'Arkansas', '', ''],
    ['CO', 'Colorado', 'https://cdphe.colorado.gov/clia-clinical-laboratory-improvement-amendments', ''],
    ['DE', 'Delaware', 'https://dhss.delaware.gov/dph/homepage/about/sections/ehdishome/labs/clia/clia-faq/', ''],
    ['GA', 'Georgia', '', ' Georgia repealed its clinical laboratory licensure, including director and personnel licensing, effective July 1, 2021 (HB 93, amending O.C.G.A. § 31-22-2); state law now requires the CLIA certificate.'],
    ['IN', 'Indiana', 'https://www.in.gov/health/cshcr/acute-and-continuing-care/clinical-laboratory-clia-licensing-and-certification-program/frequently-asked-questions', ''],
    ['IA', 'Iowa', 'https://services.shl.uiowa.edu/labcert/clia/index.xml', ''],
    ['LA', 'Louisiana', 'https://ldh.la.gov/faq/category/66', ' Louisiana licenses laboratory personnel, phlebotomists included, through the Louisiana State Board of Medical Examiners (La. R.S. 37:1311 et seq.).'],
    ['MI', 'Michigan', '', ' Michigan repealed its clinical laboratory licensure (2015 PA 104). Laboratories that culture certain pathogens must register yearly (MCL 333.20551); confirm with the state whether that applies.'],
    ['MN', 'Minnesota', 'https://www.health.state.mn.us/facilities/regulation/clia/index.html', ''],
    ['MS', 'Mississippi', '', ''],
    ['MO', 'Missouri', 'https://health.mo.gov/providers/clia-clinical-laboratory-program', ''],
    ['MT', 'Montana', 'https://dphhs.mt.gov/oig/certification/clia/cliafaqs', ' Montana licenses laboratory personnel through the Board of Allied Health Care Professionals (MCA Title 37, ch. 34, as amended by 2025 HB 502).'],
    ['NE', 'Nebraska', 'https://dhhs.ne.gov/licensure/Pages/CLIA-Clinical-Labs.aspx', ''],
    ['NC', 'North Carolina', 'https://info.ncdhhs.gov/DHSR/ahc/clia/cliafaq.html', ' Laboratories doing HIV testing need state certification (G.S. 130A-148(a)), issued every two years.'],
    ['ND', 'North Dakota', 'https://www.hhs.nd.gov/health-facilities/clia-laboratories', ' North Dakota licenses laboratory personnel through the Board of Clinical Laboratory Practice (NDCC ch. 43-48).'],
    ['OH', 'Ohio', 'https://odh.ohio.gov/know-our-programs/lab-certification-clia', ' Laboratories doing blood lead analysis need Ohio Department of Health approval (OAC 3701-82-02), renewed annually.'],
    ['OK', 'Oklahoma', 'https://oklahoma.gov/health/services/licensing-inspections/medical-facilities-service/facility-services-division.html', ' Workplace drug and alcohol testing facilities need a state license (OAC 310:638).'],
    ['SC', 'South Carolina', 'https://dph.sc.gov/professionals/healthcare-quality/clia/clia-faqs', ''],
    ['SD', 'South Dakota', 'https://doh.sd.gov/healthcare-professionals/health-facility-licensure/healthcare-facility-licensure', ''],
    ['VT', 'Vermont', 'https://www.healthvermont.gov/lab/certification', ' Workplace drug testing laboratories need annual approval from the Department of Health (21 V.S.A. §§ 514 to 520).'],
    ['VA', 'Virginia', 'https://www.vdh.virginia.gov/licensure-and-certification/division-of-acute-care-services/laboratories/', ''],
    ['WI', 'Wisconsin', 'https://www.dhs.wisconsin.gov/regulations/medical/lab-clinical.htm', ''],
    ['WY', 'Wyoming', '', ' Wyoming repealed its clinical laboratory licensure effective July 1, 2016 (2016 SF0044).'],
  ] as const).map<StateRegistryRow>(([code, name, url, extra]) => row({
    state_code: code,
    state_name: name,
    licensure_required: 'no',
    authority_name: 'CMS State Agency (federal CLIA program); state surveys conducted by the State Survey Agency on behalf of CMS.',
    authority_url: url || null,
    application_form_name: 'CMS Form 116 (CLIA Application for Certification)',
    fee_description: 'Federal CLIA biennial certificate fee scaled by certificate type and annual test volume; per the CMS published CLIA fee schedule.',
    renewal_cadence: 'biennial',
    notes: CLIA_ONLY_NOTE + extra,
    source_citation: CLIA_SOURCE,
  })),
];
