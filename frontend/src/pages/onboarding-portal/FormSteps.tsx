import type { ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import type {
  OnboardingAddress,
  OnboardingBank,
  OnboardingEducationRow,
  OnboardingEmergency,
  OnboardingExperienceRow,
  OnboardingPersonal,
  OnboardingStatutory,
} from "@/lib/api-client/custom-hooks";
import { CheckField, SelectField, TextField } from "./fields";
import type { Translate } from "./i18n";
import { EMPTY_ADDRESS, EMPTY_EDUCATION, EMPTY_EXPERIENCE, type Drafts } from "./logic";

// The seven form steps of the portal. Each writes into its section's draft; the page saves the draft a moment after the
// candidate stops typing (one PUT per section) and shows the problems once the candidate tries to go on.

export type StepProps = {
  drafts: Drafts;
  update: <K extends keyof Drafts>(section: K, next: Drafts[K]) => void;
  /** The translated problem of a field, when problems are shown. */
  err: (field: string) => string | null;
  disabled: boolean;
  t: Translate;
};

const GRID = "grid gap-4 sm:grid-cols-2";

function Intro({ children }: { children: string }) {
  return <p className="text-sm text-slate-600">{children}</p>;
}

export function PersonalStep({ drafts, update, err, disabled, t }: StepProps) {
  const p = drafts.personal;
  const set = (key: keyof OnboardingPersonal, value: unknown) => update("personal", { ...p, [key]: value });
  return (
    <div className={GRID}>
      <TextField
        className="sm:col-span-2"
        label={t("fullName")}
        value={p.fullName}
        onChange={(v) => set("fullName", v)}
        error={err("fullName")}
        autoComplete="name"
        disabled={disabled}
        testId="f-fullName"
      />
      <TextField
        label={t("dob")}
        type="date"
        value={p.dateOfBirth}
        onChange={(v) => set("dateOfBirth", v || null)}
        error={err("dateOfBirth")}
        autoComplete="bday"
        disabled={disabled}
        testId="f-dateOfBirth"
      />
      <SelectField
        label={t("gender")}
        value={p.gender}
        onChange={(v) => set("gender", v)}
        options={[
          { value: "male", label: t("male") },
          { value: "female", label: t("female") },
          { value: "other", label: t("other") },
        ]}
        placeholder={t("choose")}
        error={err("gender")}
        disabled={disabled}
        testId="f-gender"
      />
      <SelectField
        label={t("maritalStatus")}
        value={p.maritalStatus}
        onChange={(v) => set("maritalStatus", v)}
        options={[
          { value: "single", label: t("single") },
          { value: "married", label: t("married") },
          { value: "divorced", label: t("divorced") },
          { value: "widowed", label: t("widowed") },
        ]}
        placeholder={t("choose")}
        optional
        optionalText={t("optional")}
        disabled={disabled}
        testId="f-maritalStatus"
      />
      <SelectField
        label={t("bloodGroup")}
        value={p.bloodGroup}
        onChange={(v) => set("bloodGroup", v)}
        options={["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"].map((g) => ({ value: g, label: g }))}
        placeholder={t("choose")}
        optional
        optionalText={t("optional")}
        disabled={disabled}
        testId="f-bloodGroup"
      />
      <TextField
        label={t("fatherOrSpouse")}
        value={p.fatherOrSpouseName}
        onChange={(v) => set("fatherOrSpouseName", v)}
        optional
        optionalText={t("optional")}
        disabled={disabled}
        testId="f-fatherOrSpouseName"
      />
      <TextField
        label={t("nationality")}
        value={p.nationality}
        onChange={(v) => set("nationality", v)}
        disabled={disabled}
        testId="f-nationality"
      />
    </div>
  );
}

function AddressBlock({
  field,
  title,
  value,
  onChange,
  err,
  disabled,
  t,
}: {
  field: "currentAddress" | "permanentAddress";
  title: string;
  value: Partial<OnboardingAddress> | undefined;
  onChange: (next: OnboardingAddress) => void;
  err: (field: string) => string | null;
  disabled: boolean;
  t: Translate;
}) {
  const a = { ...EMPTY_ADDRESS, ...(value ?? {}) };
  const set = (part: keyof OnboardingAddress, v: string) => onChange({ ...a, [part]: v });
  const id = field === "currentAddress" ? "current" : "permanent";
  return (
    <fieldset className="space-y-3">
      <legend className="mb-1 text-sm font-bold text-slate-900">{title}</legend>
      <div className={GRID}>
        <TextField
          className="sm:col-span-2"
          label={t("line1")}
          value={a.line1}
          onChange={(x) => set("line1", x)}
          error={err(`${field}.line1`)}
          autoComplete="address-line1"
          disabled={disabled}
          testId={`f-${id}Line1`}
        />
        <TextField
          className="sm:col-span-2"
          label={t("line2")}
          value={a.line2}
          onChange={(x) => set("line2", x)}
          optional
          optionalText={t("optional")}
          autoComplete="address-line2"
          disabled={disabled}
          testId={`f-${id}Line2`}
        />
        <TextField
          label={t("city")}
          value={a.city}
          onChange={(x) => set("city", x)}
          error={err(`${field}.city`)}
          autoComplete="address-level2"
          disabled={disabled}
          testId={`f-${id}City`}
        />
        <TextField
          label={t("district")}
          value={a.district}
          onChange={(x) => set("district", x)}
          optional
          optionalText={t("optional")}
          disabled={disabled}
          testId={`f-${id}District`}
        />
        <TextField
          label={t("state")}
          value={a.state}
          onChange={(x) => set("state", x)}
          error={err(`${field}.state`)}
          autoComplete="address-level1"
          placeholder="Tamil Nadu"
          disabled={disabled}
          testId={`f-${id}State`}
        />
        <TextField
          label={t("pincode")}
          value={a.pincode}
          onChange={(x) => set("pincode", x.replace(/[^\d]/g, "").slice(0, 6))}
          error={err(`${field}.pincode`)}
          inputMode="numeric"
          autoComplete="postal-code"
          disabled={disabled}
          testId={`f-${id}Pincode`}
        />
      </div>
    </fieldset>
  );
}

export function ContactStep({ drafts, update, err, disabled, t }: StepProps) {
  const p = drafts.personal;
  const set = (key: keyof OnboardingPersonal, value: unknown) => update("personal", { ...p, [key]: value });
  return (
    <div className="space-y-6">
      <div className={GRID}>
        <TextField
          label={t("mobile")}
          type="tel"
          inputMode="tel"
          value={p.mobile}
          onChange={(v) => set("mobile", v)}
          error={err("mobile")}
          autoComplete="tel"
          disabled={disabled}
          testId="f-mobile"
        />
        <TextField
          label={t("altMobile")}
          type="tel"
          inputMode="tel"
          value={p.alternateMobile}
          onChange={(v) => set("alternateMobile", v)}
          error={err("alternateMobile")}
          optional
          optionalText={t("optional")}
          disabled={disabled}
          testId="f-alternateMobile"
        />
        <TextField
          className="sm:col-span-2"
          label={t("personalEmail")}
          type="email"
          inputMode="email"
          value={p.personalEmail}
          onChange={(v) => set("personalEmail", v)}
          error={err("personalEmail")}
          autoComplete="email"
          optional
          optionalText={t("optional")}
          disabled={disabled}
          testId="f-personalEmail"
        />
      </div>
      <AddressBlock
        field="currentAddress"
        title={t("currentAddress")}
        value={p.currentAddress}
        onChange={(next) => set("currentAddress", next)}
        err={err}
        disabled={disabled}
        t={t}
      />
      <CheckField
        label={t("permanentSame")}
        checked={p.permanentSame !== false}
        onChange={(on) => set("permanentSame", on)}
        disabled={disabled}
        testId="f-permanentSame"
      />
      {p.permanentSame === false && (
        <AddressBlock
          field="permanentAddress"
          title={t("permanentAddress")}
          value={p.permanentAddress}
          onChange={(next) => set("permanentAddress", next)}
          err={err}
          disabled={disabled}
          t={t}
        />
      )}
    </div>
  );
}

export function EmergencyStep({ drafts, update, err, disabled, t }: StepProps) {
  const e = drafts.emergency;
  const set = (key: keyof OnboardingEmergency, value: string) => update("emergency", { ...e, [key]: value });
  return (
    <div className="space-y-4">
      <Intro>{t("emergencyIntro")}</Intro>
      <div className={GRID}>
        <TextField
          className="sm:col-span-2"
          label={t("emergencyName")}
          value={e.name}
          onChange={(v) => set("name", v)}
          error={err("name")}
          disabled={disabled}
          testId="f-emergencyName"
        />
        <TextField
          label={t("relation")}
          value={e.relation}
          onChange={(v) => set("relation", v)}
          error={err("relation")}
          disabled={disabled}
          testId="f-emergencyRelation"
        />
        <TextField
          label={t("emergencyPhone")}
          type="tel"
          inputMode="tel"
          value={e.phone}
          onChange={(v) => set("phone", v)}
          error={err("phone")}
          disabled={disabled}
          testId="f-emergencyPhone"
        />
      </div>
    </div>
  );
}

function RowCard({
  title,
  onRemove,
  removeLabel,
  disabled,
  children,
  testId,
}: {
  title: string;
  onRemove?: () => void;
  removeLabel: string;
  disabled: boolean;
  children: ReactNode;
  testId: string;
}) {
  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 sm:p-4" data-testid={testId}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-slate-900">{title}</p>
        {onRemove && !disabled && (
          <button
            type="button"
            onClick={onRemove}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-red-600 hover:bg-red-50"
            data-testid={`${testId}-remove`}
          >
            <Trash2 size={13} aria-hidden /> {removeLabel}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

function AddButton({ label, onClick, testId }: { label: string; onClick: () => void; testId: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-slate-300 text-sm font-semibold text-[#006496] hover:border-[#006496] hover:bg-[#006496]/5"
      data-testid={testId}
    >
      <Plus size={15} aria-hidden /> {label}
    </button>
  );
}

export function EducationStep({ drafts, update, err, disabled, t }: StepProps) {
  const rows = drafts.education;
  const setRow = (i: number, key: keyof OnboardingEducationRow, value: unknown) =>
    update(
      "education",
      rows.map((r, j) => (j === i ? { ...r, [key]: value } : r)),
    );
  const levels = ["10th", "12th", "diploma", "ug", "pg", "other"].map((l) => ({
    value: l,
    label: t(`level_${l}` as Parameters<Translate>[0]),
  }));
  return (
    <div className="space-y-4">
      <Intro>{t("educationIntro")}</Intro>
      {err("items") && (
        <p role="alert" className="text-sm font-medium text-red-600">
          {err("items")}
        </p>
      )}
      {rows.map((r, i) => (
        <RowCard
          key={r.id ?? `new-${i}`}
          title={t("entry", { n: i + 1 })}
          onRemove={
            rows.length > 1
              ? () =>
                  update(
                    "education",
                    rows.filter((_, j) => j !== i),
                  )
              : undefined
          }
          removeLabel={t("remove")}
          disabled={disabled}
          testId={`education-${i}`}
        >
          <div className={GRID}>
            <SelectField
              label={t("level")}
              value={r.level}
              onChange={(v) => setRow(i, "level", v)}
              options={levels}
              placeholder={t("choose")}
              error={err(`items.${i}.level`)}
              disabled={disabled}
              testId={`f-education-${i}-level`}
            />
            <TextField
              label={t("course")}
              value={r.course}
              onChange={(v) => setRow(i, "course", v)}
              optional
              optionalText={t("optional")}
              disabled={disabled}
              testId={`f-education-${i}-course`}
            />
            <TextField
              className="sm:col-span-2"
              label={t("institution")}
              value={r.institution}
              onChange={(v) => setRow(i, "institution", v)}
              error={err(`items.${i}.institution`)}
              disabled={disabled}
              testId={`f-education-${i}-institution`}
            />
            <TextField
              label={t("board")}
              value={r.boardUniversity}
              onChange={(v) => setRow(i, "boardUniversity", v)}
              optional
              optionalText={t("optional")}
              disabled={disabled}
              testId={`f-education-${i}-board`}
            />
            <div className="grid grid-cols-2 gap-3">
              <TextField
                label={t("year")}
                inputMode="numeric"
                value={r.yearOfPassing ?? ""}
                onChange={(v) => {
                  const d = v.replace(/\D/g, "").slice(0, 4);
                  setRow(i, "yearOfPassing", d ? Number(d) : null);
                }}
                error={err(`items.${i}.yearOfPassing`)}
                disabled={disabled}
                testId={`f-education-${i}-year`}
              />
              <TextField
                label={t("score")}
                value={r.score}
                onChange={(v) => setRow(i, "score", v)}
                optional
                optionalText={t("optional")}
                disabled={disabled}
                testId={`f-education-${i}-score`}
              />
            </div>
          </div>
        </RowCard>
      ))}
      {!disabled && (
        <AddButton
          label={t("addEducation")}
          onClick={() => update("education", [...rows, { ...EMPTY_EDUCATION }])}
          testId="education-add"
        />
      )}
    </div>
  );
}

export function ExperienceStep({ drafts, update, err, disabled, t }: StepProps) {
  const rows = drafts.experience;
  const setRow = (i: number, key: keyof OnboardingExperienceRow, value: unknown) =>
    update(
      "experience",
      rows.map((r, j) => (j === i ? { ...r, [key]: value } : r)),
    );
  return (
    <div className="space-y-4">
      <Intro>{t("experienceIntro")}</Intro>
      {err("items") && (
        <p role="alert" className="text-sm font-medium text-red-600">
          {err("items")}
        </p>
      )}
      {rows.map((r, i) => (
        <RowCard
          key={r.id ?? `new-${i}`}
          title={t("entry", { n: i + 1 })}
          onRemove={
            rows.length > 1
              ? () =>
                  update(
                    "experience",
                    rows.filter((_, j) => j !== i),
                  )
              : undefined
          }
          removeLabel={t("remove")}
          disabled={disabled}
          testId={`experience-${i}`}
        >
          <div className={GRID}>
            <TextField
              label={t("company")}
              value={r.company}
              onChange={(v) => setRow(i, "company", v)}
              error={err(`items.${i}.company`)}
              disabled={disabled}
              testId={`f-experience-${i}-company`}
            />
            <TextField
              label={t("designation")}
              value={r.designation}
              onChange={(v) => setRow(i, "designation", v)}
              error={err(`items.${i}.designation`)}
              disabled={disabled}
              testId={`f-experience-${i}-designation`}
            />
            <TextField
              label={t("fromDate")}
              type="date"
              value={r.fromDate}
              onChange={(v) => setRow(i, "fromDate", v || null)}
              error={err(`items.${i}.fromDate`)}
              disabled={disabled}
              testId={`f-experience-${i}-from`}
            />
            <TextField
              label={t("toDate")}
              type="date"
              value={r.toDate}
              onChange={(v) => setRow(i, "toDate", v || null)}
              error={err(`items.${i}.toDate`)}
              disabled={disabled}
              testId={`f-experience-${i}-to`}
            />
            <TextField
              label={t("lastSalary")}
              inputMode="decimal"
              value={r.lastSalary ?? ""}
              onChange={(v) => setRow(i, "lastSalary", v.replace(/[^\d.]/g, "") || null)}
              optional
              optionalText={t("optional")}
              disabled={disabled}
              testId={`f-experience-${i}-salary`}
            />
            <TextField
              label={t("reason")}
              value={r.reasonForLeaving}
              onChange={(v) => setRow(i, "reasonForLeaving", v)}
              optional
              optionalText={t("optional")}
              disabled={disabled}
              testId={`f-experience-${i}-reason`}
            />
          </div>
        </RowCard>
      ))}
      {!disabled && (
        <AddButton
          label={t("addExperience")}
          onClick={() => update("experience", [...rows, { ...EMPTY_EXPERIENCE }])}
          testId="experience-add"
        />
      )}
    </div>
  );
}

export function BankStep({ drafts, update, err, disabled, t }: StepProps) {
  const b = drafts.bank;
  const set = (key: keyof OnboardingBank, value: string) => update("bank", { ...b, [key]: value });
  return (
    <div className="space-y-4">
      <Intro>{t("bankIntro")}</Intro>
      <div className={GRID}>
        <TextField
          className="sm:col-span-2"
          label={t("accountHolder")}
          value={b.accountHolder}
          onChange={(v) => set("accountHolder", v)}
          error={err("accountHolder")}
          disabled={disabled}
          testId="f-accountHolder"
        />
        <TextField
          label={t("bankName")}
          value={b.bankName}
          onChange={(v) => set("bankName", v)}
          error={err("bankName")}
          disabled={disabled}
          testId="f-bankName"
        />
        <TextField
          label={t("branchName")}
          value={b.branchName}
          onChange={(v) => set("branchName", v)}
          optional
          optionalText={t("optional")}
          disabled={disabled}
          testId="f-branchName"
        />
        <TextField
          label={t("accountNumber")}
          inputMode="numeric"
          autoComplete="off"
          value={b.accountNumber}
          onChange={(v) => set("accountNumber", disabled ? v : v.replace(/[^\d]/g, "").slice(0, 20))}
          error={err("accountNumber")}
          disabled={disabled}
          testId="f-accountNumber"
        />
        <TextField
          label={t("ifsc")}
          autoComplete="off"
          value={b.ifsc}
          onChange={(v) =>
            set(
              "ifsc",
              v
                .toUpperCase()
                .replace(/[^A-Z0-9]/g, "")
                .slice(0, 11),
            )
          }
          error={err("ifsc")}
          placeholder="SBIN0001234"
          disabled={disabled}
          testId="f-ifsc"
        />
      </div>
    </div>
  );
}

export function StatutoryStep({ drafts, update, err, disabled, t }: StepProps) {
  const s = drafts.statutory;
  const set = (key: keyof OnboardingStatutory, value: unknown) => update("statutory", { ...s, [key]: value });
  return (
    <div className="space-y-4">
      <Intro>{t("statutoryIntro")}</Intro>
      <div className={GRID}>
        <TextField
          label={t("aadhaar")}
          inputMode="numeric"
          autoComplete="off"
          value={s.aadhaarNumber}
          onChange={(v) => set("aadhaarNumber", disabled ? v : v.replace(/[^\d ]/g, "").slice(0, 14))}
          error={err("aadhaarNumber")}
          optional
          optionalText={t("optional")}
          placeholder="1234 5678 9012"
          disabled={disabled}
          testId="f-aadhaarNumber"
        />
        <TextField
          label={t("pan")}
          autoComplete="off"
          value={s.panNumber}
          onChange={(v) =>
            set(
              "panNumber",
              v
                .toUpperCase()
                .replace(/[^A-Z0-9]/g, "")
                .slice(0, 10),
            )
          }
          error={err("panNumber")}
          optional
          optionalText={t("optional")}
          placeholder="ABCDE1234F"
          disabled={disabled}
          testId="f-panNumber"
        />
        <TextField
          label={t("uan")}
          inputMode="numeric"
          value={s.uanNumber}
          onChange={(v) => set("uanNumber", v.replace(/[^\d]/g, "").slice(0, 12))}
          error={err("uanNumber")}
          optional
          optionalText={t("optional")}
          disabled={disabled}
          testId="f-uanNumber"
        />
        <TextField
          label={t("esi")}
          inputMode="numeric"
          value={s.esiNumber}
          onChange={(v) => set("esiNumber", v.replace(/[^\d]/g, "").slice(0, 17))}
          error={err("esiNumber")}
          optional
          optionalText={t("optional")}
          disabled={disabled}
          testId="f-esiNumber"
        />
        <div className="sm:col-span-2">
          <CheckField
            label={t("previousPf")}
            checked={!!s.previousPf}
            onChange={(on) => set("previousPf", on)}
            disabled={disabled}
            testId="f-previousPf"
          />
        </div>
      </div>
    </div>
  );
}
