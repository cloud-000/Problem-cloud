-- Materialize fallback ratings for canonical problems that lack a rating row.
-- Import contest priors with the scraper's versioned seed-ratings-export.
insert into public.problem_ratings (problem_id, scope, rating, rd)
select p.id, 'overall', par.seed_rating, par.seed_rd
from public.problems p cross join public.rating_params() par
where p.canonical_id is null
on conflict (problem_id, scope) do nothing;
