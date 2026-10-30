/**
 * Arca Resource & Complexity Limits (Phase 11.4 SEC-05)
 *
 * Centralized defensible upper bounds for:
 * - Text fields (system names, descriptions, rationales, assumptions)
 * - Array bounds (requirements, components, connections, data flows, risks, citations)
 * - Metadata nesting and payload size
 * - Graph layout complexity limits before ELK processing
 */

export const DOMAIN_LIMITS = {
  // String length bounds
  MAX_SYSTEM_NAME_CHARS: 200,
  MAX_SYSTEM_DESCRIPTION_CHARS: 4000,
  MAX_REQUIREMENT_DESCRIPTION_CHARS: 1000,
  MAX_ASSUMPTION_CHARS: 500,
  MAX_COMPONENT_NAME_CHARS: 200,
  MAX_COMPONENT_DESCRIPTION_CHARS: 2000,
  MAX_COMPONENT_RATIONALE_CHARS: 2000,
  MAX_CONNECTION_DESCRIPTION_CHARS: 1000,
  MAX_DATA_FLOW_NAME_CHARS: 200,
  MAX_DATA_FLOW_DESCRIPTION_CHARS: 2000,
  MAX_DATA_FLOW_ACTION_CHARS: 1000,
  MAX_RISK_TITLE_CHARS: 200,
  MAX_RISK_DESCRIPTION_CHARS: 2000,
  MAX_RISK_MITIGATION_CHARS: 2000,

  // Collection count bounds
  MAX_FUNCTIONAL_REQUIREMENTS_COUNT: 50,
  MAX_NON_FUNCTIONAL_REQUIREMENTS_COUNT: 50,
  MAX_CONSTRAINTS_COUNT: 50,
  MAX_ASSUMPTIONS_COUNT: 50,
  MAX_COMPONENTS_COUNT: 150,
  MAX_CONNECTIONS_COUNT: 300,
  MAX_DATA_FLOWS_COUNT: 40,
  MAX_DATA_FLOW_STEPS_COUNT: 40,
  MAX_RISKS_COUNT: 40,
  MAX_CITATIONS_COUNT: 50,

  // Graph complexity limits before ELK processing
  MAX_GRAPH_NODES: 150,
  MAX_GRAPH_EDGES: 300,

  // Metadata limits
  MAX_METADATA_ENTRIES: 30,
  MAX_METADATA_DEPTH: 3,
} as const
