import { Link } from "wouter";
import { EyeOff } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { moduleHiddenMessage } from "@shared/moduleVisibility";
import { seatModuleLabel } from "@shared/schema";

// B17: shown in place of a module's page when that module is hidden for this person in this lab (shared/moduleVisibility.ts).
// The server refuses the module's routes as well; this only says so plainly instead of a page full of errors.
export function HiddenModuleNotice({ module }: { module: string }) {
  return (
    <div className="max-w-xl mx-auto px-4 py-16" data-testid="module-hidden-notice">
      <Card>
        <CardContent className="p-6 space-y-3">
          <div className="flex items-center gap-2 text-foreground">
            <EyeOff size={18} className="shrink-0 text-muted-foreground" />
            <h1 className="text-lg font-semibold">{seatModuleLabel(module)} is hidden for you</h1>
          </div>
          <p className="text-sm text-muted-foreground">{moduleHiddenMessage(module)}</p>
          <p className="text-sm text-muted-foreground">Your own competency records, quizzes and documents to read and sign are still under My sign-offs.</p>
          <Link href="/veritaassure" className="inline-block text-sm font-medium text-primary underline">See your modules</Link>
        </CardContent>
      </Card>
    </div>
  );
}
