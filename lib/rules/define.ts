import { CATEGORY_TO_CODE } from '../codes';
import type { Rule, RuleFixture, RuleInput, RuleFinding } from './types';
import type { DiagnosticCategory, Severity } from '../types';

/** Declares a rule; derives `code` from the category so it can never drift. */
export function defineRule(def: {
  id: string;
  category: DiagnosticCategory;
  description: string;
  severity: Severity;
  fixable?: boolean;
  inputs: RuleInput[];
  fixtures: RuleFixture[];
  check: (ctx: Parameters<Rule['check']>[0]) => RuleFinding[];
}): Rule {
  return {
    meta: {
      id: def.id,
      category: def.category,
      code: CATEGORY_TO_CODE[def.category],
      description: def.description,
      severity: def.severity,
      fixable: def.fixable ?? false,
      inputs: def.inputs,
    },
    fixtures: def.fixtures,
    check: def.check,
  };
}
