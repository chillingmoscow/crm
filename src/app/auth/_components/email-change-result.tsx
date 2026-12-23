import type { ReactNode } from "react";
import Link from "next/link";
import { AlertCircle, Check } from "lucide-react";

import { AuthHeader } from "@/app/(auth)/_components/auth-ui";
import { SheerlyLogo } from "@/app/(auth)/_components/sheerly-logo";
import { Button } from "@/components/ui/button";

/** Итог ссылки из письма о смене почты: что произошло и куда идти дальше. */
export function EmailChangeResult({
  ok = false,
  title,
  children,
  href,
  action,
}: {
  ok?: boolean;
  title: string;
  children: ReactNode;
  href: string;
  action: string;
}) {
  return (
    <main className="fixed inset-0 z-50 flex flex-col items-center overflow-y-auto bg-background px-6 py-12 text-foreground">
      <SheerlyLogo className="h-8 w-auto shrink-0" />
      <div className="my-auto w-full max-w-[400px] py-10">
        <AuthHeader
          center
          icon={ok ? <Check /> : <AlertCircle />}
          tone={ok ? "success" : "warning"}
          title={title}
          description={children}
        />
        <Button asChild className="w-full">
          <Link href={href}>{action}</Link>
        </Button>
      </div>
    </main>
  );
}
