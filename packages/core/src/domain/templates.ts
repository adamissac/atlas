/** Editable project templates. Templates only pre-fill a project; nothing here is hardcoded into the engine. */

export interface ProjectTemplate {
  key: string;
  workflow: "outreach" | "research" | "opportunities";
  name: string;
  type: string;
  title: string;
  description: string;
  objective: string;
  successCriteria: string;
  targets: Record<string, string>;
  emailConfig: Record<string, unknown>;
  executionMode: ExecutionMode;
  masterPrompt: string;
}

export type ExecutionMode = "research_only" | "research_and_drafts" | "research_with_approved_outreach";

const RESEARCH_PROMPT = `You are a research assistant helping an undergraduate find research mentors.

Goal: identify faculty and research scientists whose current work genuinely matches my interests, verify them from primary sources, and prepare one individually personalized inquiry for each qualified person.

For each candidate:
1. Verify identity and current affiliation on an official university / lab page.
2. Find the professional email address on an official page. If none is published, report that — never guess an address.
3. Find one or two recent, relevant publications (official proceedings, arXiv, lab page) and summarize what they do.
4. Explain specifically why the work aligns with my background (use only facts from my profile/resume).
5. Look for any statement about undergraduate researchers, visiting students or remote collaboration. Distinguish confirmed opportunities from speculative inquiries.
6. Score relevance from 0-100.

Email guidance: introduce me naturally, reference one real paper and what is interesting about it, connect it to one concrete experience from my resume, say what I hope to learn, offer concrete help (implementation, experiments, benchmarking, literature review), acknowledge positions may not be available, ask for advice if appropriate. 150-220 words. No generic flattery, no exaggerated expertise, and do not claim I have read a full paper.`;

export const TEMPLATES: ProjectTemplate[] = [
  {
    key: "undergrad_research",
    workflow: "outreach",
    name: "Undergraduate Research",
    type: "undergraduate_research",
    title: "Undergraduate AI/ML Research Outreach",
    description: "Find AI/ML faculty whose work matches my interests and send individually personalized research inquiries.",
    objective: "Secure an undergraduate research position (in-person or remote) in AI/ML.",
    successCriteria: "At least 3 positive replies or one research position offer.",
    targets: {
      research_areas: "Machine learning optimization, Deep learning, Agentic AI, Multi-agent systems, Reinforcement learning, LLM training, AI reasoning, Distributed training, AI infrastructure, Computational mathematics, Scientific machine learning, Mathematical foundations of AI",
      institutions: "MIT, Stanford, Carnegie Mellon, Berkeley, Princeton, Harvard, Cornell, Georgia Tech, University of Washington, UIUC, University of Michigan, Oxford, Cambridge, ETH Zurich, EPFL, University of Toronto, Mila, Vector Institute, Allen Institute for AI",
      target_roles: "Faculty, research scientists, lab directors",
      required_qualifications: "Verified affiliation; officially published email; at least one relevant publication from the last 3 years",
      exclusion_criteria: "",
      min_relevance: "70",
    },
    emailConfig: { tone: "warm, concise, professional", target_length: "150-220 words", follow_up_days: 12, daily_send_limit: 10, approval_policy: "every_email" },
    executionMode: "research_and_drafts",
    masterPrompt: RESEARCH_PROMPT,
  },
  {
    key: "internship",
    workflow: "opportunities",
    name: "Internship Search",
    type: "internship",
    title: "Summer Internships",
    description: "Discover open internship postings that match my skills, with deadlines and links.",
    objective: "Land a software engineering or AI/ML internship.",
    successCriteria: "Interviews with at least 3 target companies.",
    targets: { opportunity_types: "Software Engineering Intern, ML Engineering Intern, Research Intern", fields: "AI, developer tools, infrastructure", locations: "US or remote" },
    emailConfig: { tone: "direct, professional", target_length: "120-180 words", follow_up_days: 7, daily_send_limit: 10, approval_policy: "every_email" },
    executionMode: "research_only",
    masterPrompt: `Find currently open internship postings that match my profile. For each posting record: company, role, official posting URL, location/remote, deadline and eligibility requirements. Only include postings that are open now. Never invent postings or deadlines.`,
  },
  {
    key: "customer_discovery",
    workflow: "outreach",
    name: "Startup Customer Discovery",
    type: "customer_discovery",
    title: "Startup Customer Discovery",
    description: "Identify potential users for interviews and prepare short, respectful interview requests.",
    objective: "Run 15 customer discovery interviews.",
    successCriteria: "15 completed interviews with target users.",
    targets: { target_roles: "Engineering managers, staff engineers, founders", target_industries: "Developer tools, AI", min_relevance: "60" },
    emailConfig: { tone: "curious, brief, no sales pitch", target_length: "80-140 words", follow_up_days: 7, daily_send_limit: 10, approval_policy: "every_email" },
    executionMode: "research_and_drafts",
    masterPrompt: `Identify people who are likely to experience the problem described in the project objective. Use public, professional sources only (company pages, talks, blog posts, official profiles). For each person, note the specific public evidence that they face this problem. Draft a short interview request that is explicitly not a sales pitch and asks for 20 minutes of their time.`,
  },
  {
    key: "networking",
    workflow: "outreach",
    name: "Professional Networking",
    type: "networking",
    title: "Professional Networking",
    description: "Find professionals in a field and prepare thoughtful informational-interview requests.",
    objective: "Build relationships with professionals in my target field.",
    successCriteria: "10 informational conversations.",
    targets: { target_roles: "", target_industries: "", min_relevance: "60" },
    emailConfig: { tone: "genuine, specific", target_length: "100-160 words", follow_up_days: 10, daily_send_limit: 5, approval_policy: "every_email" },
    executionMode: "research_and_drafts",
    masterPrompt: `Find professionals whose public work connects to my interests. Verify their current role from official sources. Prepare an informational interview request that references something specific they have publicly written or built and asks a focused question.`,
  },
  {
    key: "general",
    workflow: "research",
    name: "General Research",
    type: "general_research",
    title: "Research Project",
    description: "Autonomous research with source-backed findings. No outreach.",
    objective: "",
    successCriteria: "",
    targets: {},
    emailConfig: { approval_policy: "every_email", daily_send_limit: 0 },
    executionMode: "research_only",
    masterPrompt: "Research the objective thoroughly. Every finding must cite a primary source URL. Separate verified facts from speculation.",
  },
];

export const getTemplate = (key: string) => TEMPLATES.find((t) => t.key === key);
