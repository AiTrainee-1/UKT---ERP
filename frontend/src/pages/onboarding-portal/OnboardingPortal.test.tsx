import { act } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import OnboardingPortal from "./OnboardingPortal";
import { PORTAL_STRINGS } from "./i18n";
import { fileProblem, missingItems, prepareUpload, stepProblems, draftsOf } from "./logic";
import type { OnboardingPortalState } from "@/lib/api-client/custom-hooks";
import {
  choose,
  click,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// The candidate's onboarding portal (/onboarding/:token), behind the phase 1 code gate: the steps with the progress, the
// debounced auto-save (one PUT per step, the session header, never the HR login or cookies), the server's field errors
// inline, Review & submit and the confirmation, read-only after submitting with only HR's correction items open (and their
// reasons), the company documents (accept with the typed name) and the Tamil switch kept on the server.

type Seen = { method: string; url: string; headers: Record<string, string>; credentials?: string; body: unknown };
let seen: Seen[];
let state: OnboardingPortalState;
let saveErrors: Record<string, string>;
let otpRequired: boolean;
let uploads: FormData[];
const realFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const STEPS = [
  ["personal", "Personal details"],
  ["contact", "Contact & address"],
  ["emergency", "Emergency contact"],
  ["education", "Education"],
  ["bank", "Bank details"],
  ["statutory", "Statutory (Aadhaar, PAN, UAN, ESI)"],
  ["documents", "Documents & photo"],
  ["review", "Review & submit"],
] as const;

function baseState(over: Partial<OnboardingPortalState> = {}): OnboardingPortalState {
  return {
    candidate: {
      name: "Arun Kumar",
      firstName: "Arun",
      refNo: "ONB-2026-0012",
      designation: "Application Developer",
      department: "IT",
      unit: "HO",
      expectedJoiningDate: "2026-12-01",
      deadline: "2026-11-30",
      language: "en",
      experienceType: "fresher",
      status: "in_progress",
      statusLabel: "Form in progress",
    },
    steps: STEPS.map(([key, label]) => ({ key, label, status: "not_started", editable: true, remark: "" })),
    personal: {
      fullName: "",
      dateOfBirth: null,
      gender: "",
      maritalStatus: "",
      bloodGroup: "",
      fatherOrSpouseName: "",
      nationality: "Indian",
      personalEmail: "",
      mobile: "",
      alternateMobile: "",
      currentAddress: { line1: "", line2: "", city: "", district: "", state: "", pincode: "" },
      permanentSame: true,
      permanentAddress: { line1: "", line2: "", city: "", district: "", state: "", pincode: "" },
    },
    emergency: { name: "", relation: "", phone: "" },
    education: [],
    experience: [],
    bank: { accountHolder: "", bankName: "", branchName: "", accountNumber: "", ifsc: "", masked: false },
    statutory: { aadhaarNumber: "", panNumber: "", uanNumber: "", esiNumber: "", previousPf: false, masked: false },
    documents: [
      {
        key: "photo",
        label: "Passport-size photograph",
        helpText: "",
        requirement: "mandatory",
        status: "missing",
        remark: "",
        editable: true,
        isPhoto: true,
        file: null,
      },
    ],
    letters: [],
    corrections: [],
    correctionDeadline: null,
    correctionMessage: "",
    missing: [{ step: "personal", field: "fullName", label: "Full name" }],
    canSubmit: false,
    submitted: false,
    readOnly: false,
    progressPercent: 0,
    hrContact: { name: "Asha", phone: "9000000000", email: "hr@example.com" },
    languages: ["en", "ta"],
    otpRequired: true,
    ...over,
  };
}

/** A candidate who has filled everything in (what the server would also see as complete). */
function filledState(over: Partial<OnboardingPortalState> = {}): OnboardingPortalState {
  return baseState({
    personal: {
      ...baseState().personal!,
      fullName: "Arun Kumar",
      dateOfBirth: "1999-04-12",
      gender: "male",
      mobile: "9876543210",
      currentAddress: {
        line1: "12 Gandhi Street",
        line2: "",
        city: "Tiruppur",
        district: "",
        state: "Tamil Nadu",
        pincode: "641601",
      },
    },
    emergency: { name: "Kumar", relation: "Father", phone: "9876500000" },
    education: [
      { id: 1, level: "ug", course: "B.Sc", institution: "PSG", boardUniversity: "", yearOfPassing: 2021, score: "" },
    ],
    bank: {
      accountHolder: "Arun Kumar",
      bankName: "SBI",
      branchName: "",
      accountNumber: "123456789012",
      ifsc: "SBIN0001234",
      masked: false,
    },
    statutory: {
      aadhaarNumber: "123456789012",
      panNumber: "",
      uanNumber: "",
      esiNumber: "",
      previousPf: false,
      masked: false,
    },
    missing: [],
    documents: [],
    ...over,
  });
}

beforeAll(installBrowserStubs);
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  seen = [];
  state = baseState();
  saveErrors = {};
  otpRequired = true;
  uploads = [];
  sessionStorage.clear();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = { ...(init?.headers as Record<string, string>) };
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    seen.push({ method, url, headers, credentials: init?.credentials, body });
    const base = "/api/portal/onboarding/tok9";
    if (method === "GET" && url === base)
      return json(200, {
        purpose: "onboarding",
        email: "a***n@example.com",
        expiresAt: "2026-12-03T10:00:00+05:30",
        otpRequired,
        verified: headers["X-Portal-Session"] === "sess-9",
        company: { name: "UK Textiles", logoUrl: null },
      });
    if (method === "POST" && url === `${base}/otp`)
      return json(200, { sent: true, resendInSeconds: 60, expiresInMinutes: 10 });
    if (method === "POST" && url === `${base}/verify`)
      return json(200, { session: "sess-9", expiresAt: "2026-11-28T22:00:00+05:30" });
    if (method === "GET" && url === `${base}/state`) return json(200, state);
    if (method === "PUT" && url.startsWith(`${base}/sections/`)) {
      const key = url.split("/").pop();
      if (key === "personal" || key === "contact") state = { ...state, personal: { ...state.personal, ...body } };
      return json(200, { ...state, savedAt: "2026-11-28T11:00:00+05:30", errors: saveErrors });
    }
    if (method === "PUT" && url === `${base}/language`) {
      state = { ...state, candidate: { ...state.candidate, language: body.language } };
      return json(200, state);
    }
    if (method === "POST" && url === `${base}/submit`) {
      state = { ...state, submitted: true, readOnly: true, canSubmit: false };
      return json(200, state);
    }
    if (method === "POST" && url === `${base}/documents/photo`) {
      uploads.push(init?.body as FormData);
      state = {
        ...state,
        documents: state.documents.map((d) =>
          d.key === "photo"
            ? {
                ...d,
                status: "uploaded",
                file: { name: "me.jpg", size: 2048, uploadedAt: "2026-11-28T11:00:00+05:30" },
              }
            : d,
        ),
      };
      return json(200, { ...state, savedAt: "2026-11-28T11:00:00+05:30", errors: {} });
    }
    if (method === "POST" && url.match(/\/letters\/\d+\/acknowledge$/)) {
      state = {
        ...state,
        letters: state.letters.map((l) => ({
          ...l,
          ackStatus: body.accepted ? "accepted" : "declined",
          acknowledgedAt: "2026-11-29",
        })),
      };
      return json(200, state);
    }
    return json(404, { error: "nope" });
  }) as typeof fetch;
});

afterEach(unmount);

const signIn = async () => {
  mount("/onboarding/tok9", OnboardingPortal);
  await waitFor(() => !!q("otp-send") || !!q("onboarding-portal"), "the gate");
  if (q("otp-send")) {
    await click(must("otp-send"));
    await waitFor(() => !!q("otp-code"), "the code box");
    typeInto(must("otp-code") as HTMLInputElement, "123456");
    await click(must("otp-verify"));
  }
  await waitFor(() => !!q("onboarding-portal"), "the portal");
};

describe("the onboarding portal", () => {
  it("opens behind the code with the welcome, the step bar, and saves each step a moment after typing stops", async () => {
    await signIn();
    expect(text(must("portal-welcome"))).toBe("Welcome, Arun Kumar");
    expect(text(must("portal-step-of"))).toBe("Step 1 of 8 · Personal details");
    expect(must("portal-progress").style.width).toBe("13%");
    expect(q("dot-experience")).toBeNull(); // a fresher: no Experience step

    typeInto(must("f-fullName") as HTMLInputElement, "Arun Kumar");
    expect(must("save-state").dataset.state).toBe("saving");
    await waitFor(() => seen.some((s) => s.method === "PUT"), "the auto-save");
    const put = seen.find((s) => s.method === "PUT")!;
    expect(put.url).toBe("/api/portal/onboarding/tok9/sections/personal");
    expect(put.body).toMatchObject({ fullName: "Arun Kumar", currentAddress: { line1: "" }, permanentSame: true });
    expect(put.headers["X-Portal-Session"]).toBe("sess-9");
    await waitFor(() => must("save-state").dataset.state === "saved", "Saved");
    expect(text(must("save-state"))).toBe("Saved");
    for (const call of seen) {
      expect(call.credentials).toBe("omit");
      expect(Object.keys(call.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    }
  });

  it("shows a field the server could not take next to it, and keeps the candidate on a step with problems", async () => {
    saveErrors = { dateOfBirth: "Check the date of birth." };
    await signIn();
    typeInto(must("f-dateOfBirth") as HTMLInputElement, "2030-01-01");
    await waitFor(() => must("save-state").dataset.state === "partial", "the partial save");
    expect(text(must("step-personal"))).toContain("Check the date of birth.");

    await click(must("portal-next"));
    expect(text(must("portal-step-of"))).toBe("Step 1 of 8 · Personal details");
    expect(q("step-fix-first")).not.toBeNull();
    expect(text(must("step-personal"))).toContain("This is required."); // gender
  });

  it("moves on once the step is right", async () => {
    await signIn();
    typeInto(must("f-fullName") as HTMLInputElement, "Arun Kumar");
    typeInto(must("f-dateOfBirth") as HTMLInputElement, "1999-04-12");
    choose('[data-testid="f-gender"]', "male");
    await click(must("portal-next"));
    await waitFor(() => text(q("portal-step-of")) === "Step 2 of 8 · Contact & address", "the next step");
  });

  it("submits from Review & submit and shows the confirmation", async () => {
    state = filledState({ canSubmit: true });
    await signIn();
    await click(must("dot-review"));
    await waitFor(() => !!q("review-step"), "the review");
    const submit = must("review-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true); // not confirmed yet
    await click(must("review-confirm"));
    expect(submit.disabled).toBe(false);
    await click(submit);
    await waitFor(() => !!q("portal-done"), "the confirmation");
    expect(text(must("portal-done"))).toContain("Thank you. Your details are submitted.");
    expect(seen.find((s) => s.url.endsWith("/submit"))!.headers["X-Portal-Session"]).toBe("sess-9");
    await click(must("done-back"));
    await waitFor(() => !!q("portal-readonly"), "the read-only form");
  });

  it("keeps Submit off while the server still lists something missing", async () => {
    state = filledState({ missing: [{ step: "bank", field: "ifsc", label: "IFSC" }] });
    await signIn();
    await click(must("dot-review"));
    await waitFor(() => !!q("review-step"), "the review");
    await click(must("review-confirm"));
    expect((must("review-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(must("review-bank").dataset.missing).toBe("true");
    expect(text(must("review-bank"))).toContain("IFSC");
  });

  it("is read-only after submitting, with only HR's correction items open and their reasons", async () => {
    state = filledState({
      submitted: true,
      readOnly: false,
      steps: STEPS.map(([key, label]) => ({
        key,
        label,
        status: key === "bank" ? "correction" : "submitted",
        editable: key === "bank" || key === "review",
        remark: key === "bank" ? "The IFSC does not match" : "",
      })),
      corrections: [
        { kind: "section", key: "bank", label: "Bank details", reason: "The IFSC does not match the passbook." },
      ],
      correctionDeadline: "2026-12-02",
      canSubmit: true,
    });
    await signIn();
    // opens on the step to correct
    expect(text(must("portal-step-of"))).toBe("Step 5 of 8 · Bank details");
    expect(text(must("portal-corrections"))).toContain("The IFSC does not match the passbook.");
    expect(text(must("step-correction"))).toContain("The IFSC does not match the passbook.");
    expect((must("f-ifsc") as HTMLInputElement).disabled).toBe(false);
    await click(must("dot-personal"));
    await waitFor(() => !!q("f-fullName"), "the personal step");
    expect((must("f-fullName") as HTMLInputElement).disabled).toBe(true);
    expect(q("step-locked")).not.toBeNull();
    await click(must("dot-review"));
    await waitFor(() => !!q("review-submit"), "the review");
    expect(text(must("review-submit"))).toBe("Send my corrections");
    await click(must("review-confirm"));
    await click(must("review-submit"));
    await waitFor(() => !!q("portal-done"), "the confirmation");
    expect(text(must("portal-done"))).toContain("Thank you. Your corrections are sent.");
    expect(seen.some((s) => s.method === "POST" && s.url.endsWith("/submit"))).toBe(true);
  });

  it("opens on the company documents after verification and accepts one with the typed name", async () => {
    state = baseState({
      submitted: true,
      readOnly: true,
      missing: [],
      steps: [
        ...STEPS.map(([key, label]) => ({ key, label, status: "verified", editable: false, remark: "" })),
        { key: "letters", label: "Company documents", status: "pending", editable: true, remark: "" },
      ],
      letters: [
        {
          id: 41,
          title: "Offer letter",
          refNo: "UKT/HR/OFR/2026/0001",
          requiresAck: true,
          ackStatus: "pending",
          issuedAt: "2026-11-28T12:00:00+05:30",
          acknowledgedAt: null,
        },
      ],
      documents: [],
    });
    await signIn();
    await waitFor(() => !!q("company-documents"), "the company documents");
    await click(must("letter-41-accept"));
    typeInto(must("letter-41-name") as HTMLInputElement, "");
    await click(must("letter-41-save"));
    expect(text(must("letter-41-form"))).toContain("Type your full name.");
    typeInto(must("letter-41-name") as HTMLInputElement, "Arun Kumar");
    await click(must("letter-41-save"));
    await waitFor(() => text(q("letter-41-status")).startsWith("Accepted on"), "the acceptance");
    expect(seen.find((s) => s.url.endsWith("/acknowledge"))!.body).toEqual({ accepted: true, name: "Arun Kumar" });
  });

  it("uploads the photograph from the camera input, and refuses a PDF for it", async () => {
    await signIn();
    await click(must("dot-documents"));
    await waitFor(() => !!q("pdoc-photo"), "the documents");
    const camera = must("pdoc-photo-camera-input") as HTMLInputElement;
    expect(camera.getAttribute("accept")).toBe("image/*");
    expect(camera.getAttribute("capture")).toBe("environment");
    expect(must("pdoc-photo-file-input").getAttribute("accept")).toBe("image/*");

    const choose = async (input: HTMLInputElement, file: File) => {
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      await act(async () => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };
    await choose(
      must("pdoc-photo-file-input") as HTMLInputElement,
      new File(["%PDF"], "me.pdf", { type: "application/pdf" }),
    );
    await waitFor(() => !!q("pdoc-photo-problem"), "the refusal");
    expect(text(must("pdoc-photo-problem"))).toBe("The photograph must be a picture (JPG or PNG), not a PDF.");
    expect(uploads.length).toBe(0);

    await choose(camera, new File(["jpeg-bytes"], "me.jpg", { type: "image/jpeg" }));
    await waitFor(() => must("pdoc-photo").dataset.status === "uploaded", "the upload");
    expect(uploads.length).toBe(1);
    expect((uploads[0].get("file") as File).name).toBe("me.jpg");
    const call = seen.find((x) => x.url.endsWith("/documents/photo"))!;
    expect(call.headers["X-Portal-Session"]).toBe("sess-9");
    expect(call.credentials).toBe("omit");
  });

  it("switches to Tamil and keeps the choice on the server", async () => {
    await signIn();
    await click(must("lang-ta"));
    await waitFor(() => text(q("portal-welcome")) === "வரவேற்கிறோம், Arun Kumar", "Tamil");
    expect(text(must("portal-step-of"))).toBe("படி 1 / 8 · தனிப்பட்ட விவரங்கள்");
    expect(must("onboarding-portal").dataset.lang).toBe("ta");
    await waitFor(() => seen.some((s) => s.url.endsWith("/language")), "the save");
    expect(seen.find((s) => s.url.endsWith("/language"))!.body).toEqual({ language: "ta" });
    expect(localStorage.length).toBe(0);
  });

  it("opens without the code when the settings do not ask for it", async () => {
    otpRequired = false;
    mount("/onboarding/tok9", OnboardingPortal);
    await waitFor(() => !!q("onboarding-portal"), "the portal");
    expect(q("otp-gate")).toBeNull();
    const call = seen.find((s) => s.url.endsWith("/state"))!;
    expect(call.headers["X-Portal-Session"]).toBeUndefined();
  });
});

describe("the portal's rules", () => {
  it("has the same words in English and Tamil", () => {
    expect(Object.keys(PORTAL_STRINGS.ta).sort()).toEqual(Object.keys(PORTAL_STRINGS.en).sort());
    for (const value of Object.values(PORTAL_STRINGS.ta)) expect(value.trim()).not.toBe("");
  });

  it("checks a step with the server's field names", () => {
    const drafts = draftsOf(baseState());
    drafts.personal.mobile = "12345";
    drafts.personal.currentAddress = { line1: "1 St", line2: "", city: "X", district: "", state: "TN", pincode: "12" };
    expect(stepProblems("contact", drafts)).toEqual({ mobile: "vMobile", "currentAddress.pincode": "vPincode" });
    drafts.statutory.aadhaarNumber = "";
    expect(stepProblems("statutory", drafts).aadhaarNumber).toBe("vRequired"); // an Indian candidate
    drafts.personal.nationality = "Nepali";
    expect(stepProblems("statutory", drafts).aadhaarNumber).toBeUndefined();
    drafts.bank = { accountNumber: "XXXX 1234", masked: true };
    expect(stepProblems("bank", drafts)).toEqual({}); // locked and hidden: nothing to check
  });

  it("joins the server's missing list with its own checks", () => {
    const state = baseState({ missing: [{ step: "documents", field: "photo", label: "Passport-size photograph" }] });
    const steps = missingItems(state, draftsOf(state)).map((m) => m.step);
    expect(steps).toContain("documents");
    expect(steps).toContain("personal");
  });

  it("refuses a PDF as the photograph and lets a small JPEG go as it is", async () => {
    expect(fileProblem(new File(["%PDF"], "me.pdf", { type: "application/pdf" }), true)).toBe("photoOnly");
    expect(fileProblem(new File(["x"], "notes.docx", { type: "application/msword" }))).toBe("badType");
    const small = new File(["jpeg"], "me.jpg", { type: "image/jpeg" });
    expect(await prepareUpload(small)).toBe(small);
    const pdf = new File(["%PDF"], "cert.pdf", { type: "application/pdf" });
    expect(await prepareUpload(pdf)).toBe(pdf);
  });
});
