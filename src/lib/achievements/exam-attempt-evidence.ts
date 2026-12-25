/**
 * The attempt an exam trophy was earned with, as a join condition between
 * `user_achievement owned` and `attempt evidence_attempt`. The id is read out
 * of the evidence text so the attempt's primary key can be used; comparing the
 * whole text keeps any other kind of evidence from matching.
 */
export const EXAM_ATTEMPT_EVIDENCE_JOIN = `evidence_attempt.id=case
    when pg_input_is_valid(substr(owned.evidence_id,14),'uuid') then substr(owned.evidence_id,14)::uuid
  end
  and owned.evidence_id='exam-attempt:' || evidence_attempt.id::text`;
