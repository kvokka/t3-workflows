In `answers`, reply only to requests shown below for this repository, once per (`from`, `id`).
Each reply includes `from`, `id`, `status` and `note`. A `done` reply requires committed work and says what
the neighbour gets and where (file, commit). A `refused` reply explains why and what the neighbour can
do instead. An answer stays while the request is unchanged. An unanswered request keeps the loop from passing.
When sent back after green CI, answer all open requests now. Return `done` if ready. The same clean
commit on the same branch with unchanged CI commands keeps that result. New work requires fresh CI.
