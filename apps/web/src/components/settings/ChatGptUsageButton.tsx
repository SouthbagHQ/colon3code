import { T } from "gt-react";
import type { ComponentProps } from "react";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { ExternalLinkIcon } from "~/icons";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";

export function ChatGptUsageButton(props: Omit<ComponentProps<typeof Button>, "onClick">) {
  return (
    <Button
      variant="ghost-muted"
      size="sm"
      {...props}
      onClick={() => void ensureLocalApi().shell.openExternal(CHATGPT_USAGE_URL)}
    >
      <T>manage usage</T>
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}
