import { KeepForm } from "@/components/KeepForm";

/** Here and not on the page: an error draws the page fresh, and what was typed has to outlive that. */
export default function FromPlansLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <KeepForm />
    </>
  );
}
