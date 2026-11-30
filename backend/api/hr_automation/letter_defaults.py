"""The default letter templates (owner 2026-11-28): created once by letters.ensure_defaults(), then they are HR's to edit,
deactivate or delete (Recruitment -> Settings -> Letter templates). Nothing here is used at send time: a letter is always
rendered from the template as HR left it.

Body format (letters.py): blank lines between paragraphs, "# " a heading, "- " a bullet, **bold**, {{variables}},
[[signature]] where the signature block goes, [[table:Label={{variable}};Label 2={{variable_2}}]] a two-column details
table (a row whose value is empty is left out). A line whose variables are all empty is left out too.
"""

# (module, key, name, title, ref_prefix, requires_ack, salary_related, description, body)
ONBOARDING = [
    (
        "offer_letter",
        "Offer letter",
        "OFFER LETTER",
        "OFR",
        False,
        True,
        "The offer of employment: position, department, joining date, salary and probation.",
        """**{{employee_name}}**
{{email}}

**Subject: Offer of employment - {{designation}}**

Dear {{employee_name}},

We are pleased to offer you employment with {{company_name}} on the terms set out below. We were impressed by your experience and believe you will be a valuable member of our team.

[[table:Position={{designation}};Department={{department}};Reporting to={{reporting_manager}};Work location={{work_location}};Date of joining={{joining_date}};Fixed monthly salary={{fixed_salary}};Probation period={{probation_period}}]]

Your detailed salary structure is set out in a separate letter. All payments are subject to applicable statutory deductions.

During your probation your performance and conduct will be reviewed. On its successful completion you will be confirmed in writing.

This offer is subject to the verification of your documents and references.
Please confirm your acceptance by {{offer_valid_until}}.

We look forward to welcoming you to {{company_name}}.

[[signature]]""",
    ),
    (
        "salary_structure",
        "Salary structure",
        "SALARY STRUCTURE",
        "SAL",
        False,
        True,
        "The monthly salary split (Basic, DA, Retention | Other, Petrol, RHA, Special, CA).",
        """**{{employee_name}}** ({{employee_code}})
{{designation}}, {{department}}

Dear {{employee_name}},

Further to your offer of employment, your monthly salary structure with effect from {{joining_date}} is as follows.

# Earnings (per month)

[[table:Basic={{salary_basic}};DA={{salary_da}};Retention allowance={{salary_retention}};Other allowance={{salary_other}};Petrol allowance={{salary_petrol}};RHA={{salary_rha}};Special allowance={{salary_special}};CA={{salary_ca}};Fixed monthly salary={{fixed_salary}}]]

PF, ESI, professional tax and income tax are deducted as the law requires. Salary is paid every month by bank transfer.

This salary structure is confidential. Please do not share it.

[[signature]]""",
    ),
    (
        "appointment_letter",
        "Appointment letter",
        "APPOINTMENT LETTER",
        "APT",
        False,
        True,
        "The formal appointment and its terms, after the offer is accepted.",
        """**{{employee_name}}** ({{employee_code}})

**Subject: Letter of appointment**

Dear {{employee_name}},

With reference to your acceptance of our offer, we are pleased to appoint you as **{{designation}}** in the **{{department}}** department of {{company_name}} with effect from {{joining_date}}.

# Terms of appointment

- You will report to {{reporting_manager}}, or to anyone the management names in their place.
- Your fixed monthly salary is {{fixed_salary}}, as set out in your salary structure.
- You will be on probation for {{probation_period}} from your date of joining. Your appointment will be confirmed in writing on its successful completion.
- Your working hours are {{working_hours}}, and may change with operational needs.
- You will follow the company's policies, standing orders and code of conduct, as amended from time to time.
- Either side may end the employment by giving notice as per company policy and the applicable law.

Please sign and return a copy of this letter as your acceptance of these terms.

[[signature]]""",
    ),
    (
        "policy_handbook",
        "Policy handbook acknowledgement",
        "EMPLOYEE POLICY HANDBOOK",
        "POL",
        True,
        False,
        "The new joiner confirms they have read the Employee Policy Handbook.",
        """Dear {{employee_name}},

Welcome to {{company_name}}. The Employee Policy Handbook explains how we work together, and every employee is expected to read and follow it.

# The handbook covers

- Working hours, attendance, punctuality and the biometric punch
- Leave, holidays, permissions and On-Duty
- Salary, advances, PF, ESI and statutory deductions
- Code of conduct, workplace behaviour and the prevention of harassment
- Health, safety and the care of company property
- Confidentiality and the use of company information
- Grievances and the disciplinary procedure

# Acknowledgement

I, **{{employee_name}}** ({{employee_code}}), confirm that I have received and read the Employee Policy Handbook of {{company_name}}, that I understand it, and that I agree to follow it as amended from time to time.

[[signature]]""",
    ),
    (
        "confidentiality_agreement",
        "Confidentiality agreement",
        "CONFIDENTIALITY AGREEMENT",
        "NDA",
        True,
        False,
        "The employee agrees to keep the company's information confidential, during and after employment.",
        """This agreement is made on {{today}} between **{{company_name}}** ("the Company") and **{{employee_name}}** ({{employee_code}}, {{designation}}) ("the Employee").

# 1. Confidential information

Confidential information means any information about the Company's business that is not public, including designs, patterns, costing, prices, customers, suppliers, orders, production methods, employee data and financial information, in any form.

# 2. The Employee's obligations

- Keep confidential information secret and use it only for the Company's work.
- Not copy, remove or share it with anyone outside the Company without written permission.
- Return every document, file and device of the Company when the employment ends.
- Report any loss or misuse of confidential information to HR at once.

# 3. Duration

These obligations apply during the employment and continue after it ends.

# 4. Breach

A breach of this agreement may lead to disciplinary action, including termination, and to legal action for any loss caused.

By accepting this agreement the Employee confirms that they have read and understood it and agree to be bound by it.

[[signature]]""",
    ),
    (
        "joining_report",
        "Joining report",
        "JOINING REPORT",
        "JNR",
        False,
        False,
        "The new joiner reports for duty on the first day; HR confirms the joining.",
        """To,
The HR Department,
{{company_name}}

**Subject: Joining report**

I, **{{employee_name}}**, report for duty today as **{{designation}}** in the **{{department}}** department, as per my appointment.

[[table:Employee code={{employee_code}};Date of joining={{joining_date}};Department={{department}};Designation={{designation}};Reporting to={{reporting_manager}};Unit={{unit}}]]

I have submitted my documents for verification and will follow the rules and policies of the company.

**Employee signature:** ____________________

# For HR use

Joining verified and the employee record created on ____________________.

[[signature]]""",
    ),
    (
        "welcome_letter",
        "Welcome letter",
        "WELCOME TO THE TEAM",
        "WEL",
        False,
        False,
        "A warm welcome with the first-day steps.",
        """Dear {{employee_name}},

On behalf of everyone at {{company_name}}, welcome to the team.

We are delighted that you have joined us as **{{designation}}** in the **{{department}}** department. Your first day is {{joining_date}}.
{{reporting_manager}} will help you settle in.

# Your first days

- Collect your ID card and complete your biometric registration with HR.
- Install the employee app to see your attendance, leave and salary slips.
- Read the Employee Policy Handbook and ask HR about anything that is not clear.

If you need any help, please contact {{hr_contact}}.

We wish you a rewarding career with us.

[[signature]]""",
    ),
]

OFFBOARDING = [
    (
        "resignation_acknowledgement",
        "Resignation acknowledgement",
        "RESIGNATION ACKNOWLEDGEMENT",
        "RSA",
        False,
        False,
        "Confirms the resignation was received and is being reviewed.",
        """**{{employee_name}}** ({{employee_code}})
{{designation}}, {{department}}

Dear {{employee_name}},

This is to acknowledge that we received your resignation dated {{resignation_date}}.

Your resignation is being reviewed by your Department Head and HR. We will write to you to confirm its acceptance and your last working day.

Until then, please continue your duties as usual. If you would like to discuss your decision, please speak to your Department Head or HR.

[[signature]]""",
    ),
    (
        "resignation_acceptance",
        "Resignation acceptance",
        "RESIGNATION ACCEPTANCE LETTER",
        "RSN",
        False,
        False,
        "Accepts the resignation, names the last working day and the handover steps.",
        """**{{employee_name}}** ({{employee_code}})
{{designation}}, {{department}}

**Subject: Acceptance of resignation**

Dear {{employee_name}},

With reference to your resignation dated {{resignation_date}}, we confirm that your resignation has been accepted. Your last working day with {{company_name}} will be **{{last_working_date}}**.

Before your last working day, please:

- Hand over your work, documents and files to your Department Head or the person they name.
- Return your ID card, tools, uniform and any other company property.
- Complete the exit clearance with every department.

Your full and final settlement will be processed as per company policy once the clearance is complete.

We thank you for your contribution and wish you success in the future.

[[signature]]""",
    ),
    (
        "lwd_confirmation",
        "Last working day confirmation",
        "LAST WORKING DAY CONFIRMATION",
        "LWD",
        False,
        False,
        "Confirms the last working day.",
        """**{{employee_name}}** ({{employee_code}})

**Subject: Confirmation of last working day**

Dear {{employee_name}},

This is to confirm that your last working day with {{company_name}} is **{{last_working_date}}**.

[[table:Employee code={{employee_code}};Designation={{designation}};Department={{department}};Date of resignation={{resignation_date}};Last working day={{last_working_date}}]]

Please complete your handover and exit clearance on or before that day. Your relieving letter and full and final settlement will follow once the clearance is complete.

[[signature]]""",
    ),
    (
        "no_dues_certificate",
        "No dues certificate",
        "NO DUES CERTIFICATE",
        "NDC",
        False,
        False,
        "Certifies that the leaving employee owes nothing to the company.",
        """This is to certify that **{{employee_name}}** ({{employee_code}}), {{designation}} in the {{department}} department, has no dues outstanding to {{company_name}} as on {{last_working_date}}.

Every department has confirmed that the employee has returned all company property and settled all dues.

[[table:Employee code={{employee_code}};Department={{department}};Designation={{designation}};Last working day={{last_working_date}}]]

This certificate is issued for the employee's full and final settlement.

[[signature]]""",
    ),
    (
        "relieving_letter",
        "Relieving letter",
        "RELIEVING LETTER",
        "REL",
        False,
        False,
        "Relieves the employee from duty after the exit clearance.",
        """**{{employee_name}}** ({{employee_code}})

**Subject: Relieving letter**

Dear {{employee_name}},

With reference to your resignation dated {{resignation_date}}, you are relieved from your duties with {{company_name}} at the close of business on **{{last_working_date}}**.

You worked with us as **{{designation}}** in the **{{department}}** department from {{joining_date}} to {{last_working_date}}.

We confirm that you have completed the exit clearance and handed over your responsibilities.

We thank you for your services and wish you success in your future career.

[[signature]]""",
    ),
    (
        "experience_certificate",
        "Experience certificate",
        "EXPERIENCE CERTIFICATE",
        "EXP",
        False,
        False,
        "Certifies the period of employment and the last position held.",
        """**TO WHOMSOEVER IT MAY CONCERN**

This is to certify that **{{employee_name}}** (employee code {{employee_code}}) worked with {{company_name}} from **{{joining_date}}** to **{{last_working_date}}**.

At the time of leaving, {{employee_name}} held the position of **{{designation}}** in the **{{department}}** department.

During this period we found {{employee_name}} sincere, hardworking and dependable, and their conduct was good.

We wish {{employee_name}} every success in the future.

[[signature]]""",
    ),
    (
        "service_certificate",
        "Service certificate",
        "SERVICE CERTIFICATE",
        "SRV",
        False,
        False,
        "The record of service: dates, position and period of service.",
        """**TO WHOMSOEVER IT MAY CONCERN**

This is to certify that **{{employee_name}}** was in the service of {{company_name}} as set out below.

[[table:Employee code={{employee_code}};Designation={{designation}};Department={{department}};Date of joining={{joining_date}};Last working day={{last_working_date}};Period of service={{service_period}}]]

This certificate is issued at the request of the employee.

[[signature]]""",
    ),
    (
        "fnf_statement",
        "Full and final settlement statement",
        "FULL AND FINAL SETTLEMENT",
        "FNF",
        False,
        True,
        "The full and final settlement: earnings, deductions, net amount and payment date.",
        """**{{employee_name}}** ({{employee_code}})
{{designation}}, {{department}}

Dear {{employee_name}},

Your full and final settlement with {{company_name}}, following your last working day on {{last_working_date}}, is as follows.

[[table:Earnings={{fnf_earnings}};Deductions={{fnf_deductions}};Net amount payable={{fnf_net}};Payment date={{fnf_payment_date}}]]

The net amount will be paid to your registered bank account. HR can share the detailed working on request. If you find any difference, please write to HR within 15 days of this statement.

[[signature]]""",
    ),
    (
        "farewell_letter",
        "Farewell letter",
        "FAREWELL",
        "FWL",
        False,
        False,
        "A warm thank-you and farewell.",
        """Dear {{employee_name}},

As you leave {{company_name}} on {{last_working_date}}, we would like to thank you for your time with us as **{{designation}}** in the **{{department}}** department.

Your work and the relationships you built here are valued, and you will be missed by your colleagues.

We wish you good health, happiness and success in everything you do next. Our doors remain open, and we hope to stay in touch.

With warm regards,

[[signature]]""",
    ),
]


def all_defaults() -> list[dict]:
    out = []
    for module, rows in (("onboarding", ONBOARDING), ("offboarding", OFFBOARDING)):
        for key, name, title, prefix, ack, salary, description, body in rows:
            out.append(
                {
                    "module": module,
                    "key": key,
                    "name": name,
                    "title": title,
                    "ref_prefix": prefix,
                    "requires_ack": ack,
                    "salary_related": salary,
                    "description": description,
                    "body": body,
                }
            )
    return out
