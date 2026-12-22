import {data} from 'react-router';
import {z} from 'zod';
import {THEME_PREFERENCES} from '~/utils/theme';
import {setTheme} from '~/utils/theme.server';
import type {Route} from './+types/resources.theme-switch';

export const ThemeFormSchema = z.object({
  theme: z.literal(THEME_PREFERENCES),
});

export const action = async ({request}: Route.ActionArgs) => {
  const formData = await request.formData();
  const submission = ThemeFormSchema.safeParse({
    theme: formData.get('theme'),
  });

  if (!submission.success) {
    return data(
      {errors: z.flattenError(submission.error), result: 'error'} as const,
      {status: 400}
    );
  }

  return data({result: 'success'} as const, {
    headers: {'set-cookie': setTheme(submission.data.theme)},
  });
};
