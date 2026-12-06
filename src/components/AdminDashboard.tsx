import React, { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Calendar, RefreshCw } from "lucide-react";
import { formatBookingDateHuman } from "../utils/bookingPersistence";
import { isSlotInPastIst } from "../utils/istTime";
import type { CareCallDatabaseState } from "../types/laya";

interface AdminDashboardProps {
  onBackHome: () => void;
  onOpenBooking: () => void;
  onStateRefresh?: () => void;
}

export function AdminDashboard({
  onBackHome,
  onOpenBooking,
  onStateRefresh,
}: AdminDashboardProps) {
  const [state, setState] = useState<CareCallDatabaseState | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    setLoading(true);
    setErrorText(null);
    try {
      const res = await fetch("/api/state");
      if (!res.ok) throw new Error("load_failed");
      const data = (await res.json()) as CareCallDatabaseState;
      setState(data);
      onStateRefresh?.();
    } catch {
      setErrorText(
        "Unable to load clinic bookings right now. Please tap Refresh to try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [onStateRefresh]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const hospitals = state?.hospitals || [];
  const doctors = state?.doctors || [];
  const openSlotsCount = (state?.slots || []).filter(
    (s) => s.available && !isSlotInPastIst(s.date, s.time),
  ).length;
  const appointments = state?.appointments || [];

  return (
    <div
      data-testid="admin-dashboard"
      className="min-h-screen bg-[#faf7f2] text-[18px] text-[#100d0b]"
    >
      <header className="border-b-2 border-stone-300 bg-white">
        <div className="mx-auto flex max-w-[1040px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-stone-300 bg-stone-100 px-4 py-2 text-base font-bold text-[#100d0b] hover:bg-stone-200 transition-colors"
            >
              <ArrowLeft size={18} />
              <span>Home</span>
            </button>
            <span
              aria-hidden="true"
              className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#0b5d4e] text-2xl font-bold text-white"
            >
              L
            </span>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#100d0b] sm:text-3xl">
                CareCall Admin
              </h1>
              <p className="text-sm font-medium text-stone-600">
                Real appointments from the clinic store
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void loadState()}
              disabled={loading}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border-2 border-stone-400 bg-white px-4 py-2 text-base font-bold text-[#100d0b] hover:bg-stone-100 disabled:opacity-50"
            >
              <RefreshCw size={18} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onOpenBooking}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#0b5d4e] px-5 py-2 text-base font-bold text-white hover:bg-[#094a3e]"
            >
              <Calendar size={18} />
              <span>Book a Doctor Visit</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1040px] px-4 py-8 sm:px-6 space-y-8">
        {errorText ? (
          <div
            role="alert"
            className="rounded-2xl border-2 border-amber-600 bg-amber-50 p-5 text-lg font-bold text-amber-950"
          >
            {errorText}
          </div>
        ) : null}

        {/* Real counts only */}
        <section aria-label="Directory and booking summary">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border-2 border-stone-300 bg-white p-5">
              <p className="text-sm font-bold uppercase tracking-wider text-stone-600">
                Total Bookings
              </p>
              <p
                data-testid="admin-bookings-count"
                className="mt-2 text-4xl font-bold text-[#0b5d4e] tabular-nums"
              >
                {appointments.length}
              </p>
            </div>
            <div className="rounded-2xl border-2 border-stone-300 bg-white p-5">
              <p className="text-sm font-bold uppercase tracking-wider text-stone-600">
                Verified Hospitals
              </p>
              <p className="mt-2 text-4xl font-bold text-[#100d0b] tabular-nums">
                {hospitals.length}
              </p>
            </div>
            <div className="rounded-2xl border-2 border-stone-300 bg-white p-5">
              <p className="text-sm font-bold uppercase tracking-wider text-stone-600">
                Verified Doctors
              </p>
              <p className="mt-2 text-4xl font-bold text-[#100d0b] tabular-nums">
                {doctors.length}
              </p>
            </div>
            <div className="rounded-2xl border-2 border-stone-300 bg-white p-5">
              <p className="text-sm font-bold uppercase tracking-wider text-stone-600">
                Open OPD Slots
              </p>
              <p className="mt-2 text-4xl font-bold text-[#100d0b] tabular-nums">
                {openSlotsCount}
              </p>
            </div>
          </div>
        </section>

        {/* All Real Bookings */}
        <section
          aria-label="All clinic bookings"
          className="rounded-3xl border-2 border-stone-300 bg-white p-6 sm:p-8"
        >
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-2xl font-bold text-[#100d0b]">
              All Bookings ({appointments.length})
            </h2>
          </div>

          {loading && !state ? (
            <p className="text-lg font-medium text-stone-600">
              Loading bookings...
            </p>
          ) : appointments.length === 0 ? (
            <div
              data-testid="admin-empty-bookings"
              className="rounded-2xl border-2 border-dashed border-stone-300 bg-[#fcfaf7] p-10 text-center"
            >
              <p className="text-2xl font-bold text-[#100d0b]">
                No bookings yet
              </p>
              <p className="mt-2 text-lg text-stone-600">
                Confirmed and rescheduled patient visits will appear here in real time.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {appointments.map((apt) => {
                const hasPatientName =
                  Boolean(apt.patientName?.trim()) &&
                  apt.patientName.trim().toLowerCase() !== "walk-in patient";
                const isPhoneRequest =
                  apt.bookingType === "phone_confirmation_request" ||
                  apt.status === "request";
                return (
                  <div
                    key={apt.id}
                    data-testid={`admin-booking-row-${apt.id}`}
                    className="rounded-2xl border-2 border-stone-200 bg-[#fcfaf7] p-5 grid gap-4 sm:grid-cols-5 sm:items-center"
                  >
                    <div className="sm:col-span-2">
                      <p className="text-sm font-bold uppercase tracking-wider text-stone-500">
                        Hospital & Doctor
                      </p>
                      <p className="mt-1 text-xl font-bold text-[#100d0b]">
                        {apt.hospitalName}
                      </p>
                      <p className="text-base font-semibold text-[#0b5d4e]">
                        {apt.doctorName} · {apt.speciality}
                      </p>
                      {apt.sourceUrl ? (
                        <a
                          href={apt.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-block text-xs font-bold text-[#0b5d4e] underline break-all"
                        >
                          Source: {apt.sourceUrl}
                        </a>
                      ) : null}
                    </div>

                    <div>
                      <p className="text-sm font-bold uppercase tracking-wider text-stone-500">
                        Date & Time
                      </p>
                      <p className="mt-1 text-lg font-bold text-[#100d0b] tabular-nums">
                        {isPhoneRequest || !apt.date
                          ? "Confirm by phone"
                          : formatBookingDateHuman(apt.date)}
                      </p>
                      <p className="text-lg font-bold text-[#0b5d4e] tabular-nums">
                        {isPhoneRequest ? "No slot guaranteed" : apt.time}
                      </p>
                    </div>

                    <div>
                      <p className="text-sm font-bold uppercase tracking-wider text-stone-500">
                        Patient
                      </p>
                      <p className="mt-1 text-lg font-semibold text-[#100d0b]">
                        {hasPatientName ? apt.patientName.trim() : "Walk-in"}
                      </p>
                    </div>

                    <div className="sm:text-right">
                      <span
                        className={`inline-block rounded-full px-3.5 py-1 text-sm font-bold capitalize ${
                          apt.status === "cancelled"
                            ? "bg-red-100 text-red-900"
                            : apt.status === "rescheduled" || isPhoneRequest
                              ? "bg-amber-100 text-amber-900"
                              : "bg-emerald-100 text-emerald-900"
                        }`}
                      >
                        {isPhoneRequest ? "Request" : apt.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
