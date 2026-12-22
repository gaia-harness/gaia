import type {ComponentProps} from 'react';
import {parseWithZod} from '@conform-to/zod/v4';
import i18next from 'i18next';
import {expect, fn, waitFor, within} from 'storybook/test';
import stubs from 'test/stubs';
import preview from '#.storybook/preview';
import {ComposedForm, composedFormSchema} from './composed-form';

type PostedEntries = [string, string][];

type StoryArgs = ComponentProps<typeof ComposedForm> & {
  holdAction?: () => Promise<void>;
  isActionHeld?: boolean;
  onSubmit: (entries: PostedEntries) => void;
  serverEmailError?: string;
};

// The form posts to its own route, so the story observes the submission through
// the route's own action rather than a separate path.
const meta = preview.type<{args: StoryArgs}>().meta({
  args: {onSubmit: fn()},
  component: ComposedForm,
  decorators: [
    stubs.reactRouter(({args}) => {
      const {holdAction, isActionHeld, onSubmit, serverEmailError} =
        args as StoryArgs;

      return {
        action: async ({request}) => {
          const formData = await request.formData();

          onSubmit(
            [...formData.entries()].map(([key, value]) => [key, String(value)])
          );

          // A held action never settles, so the pending state stays put for
          // the accessibility scan instead of racing the re-enable transition.
          if (isActionHeld) {
            await new Promise(() => {});
          }

          // A releasable hold keeps the pending state observable until the
          // play lets the action settle.
          await holdAction?.();

          const submission = parseWithZod(formData, {
            schema: composedFormSchema,
          });

          return submission.reply(
            serverEmailError ?
              {fieldErrors: {email: [serverEmailError]}}
            : undefined
          );
        },
      };
    }),
  ],
  render: () => <ComposedForm />,
  title: 'Components/Form/ComposedForm',
});

export const Default = meta.story({});

export const Disabled = meta.story({
  render: () => <ComposedForm disabled={true} />,
});

// Base UI renders checkboxes and radios as spans marked aria-disabled, which
// toBeDisabled does not read.
const isDisabled = (control: HTMLElement) =>
  control.matches(':disabled') ||
  control.getAttribute('aria-disabled') === 'true';

Disabled.test('disables every control', async ({canvas}) => {
  const controls = [
    ...canvas.getAllByRole('textbox'),
    canvas.getByLabelText(i18next.t('password')),
    canvas.getByRole('combobox'),
    ...canvas.getAllByRole('checkbox'),
    ...canvas.getAllByRole('radio'),
    ...canvas.getAllByRole('button'),
  ];

  await expect(controls.filter((control) => !isDisabled(control))).toEqual([]);
});

const getColorCheckboxes = (canvasElement: HTMLElement): HTMLElement[] =>
  within(canvasElement).getAllByRole('checkbox', {name: /Blue|Green|Red/});

export const EmptySubmit = meta.story({
  play: async ({canvas, userEvent}) => {
    await userEvent.click(
      canvas.getByRole('button', {name: i18next.t('form.submit')})
    );
  },
});

EmptySubmit.test(
  'marks every invalid control, ties it to its error and names the groups',
  async ({canvas, canvasElement}) => {
    const invalidControls = [
      canvas.getByRole('textbox', {name: i18next.t('name')}),
      ...getColorCheckboxes(canvasElement),
      canvas.getByRole('radiogroup', {name: 'Size'}),
    ];

    for (const control of invalidControls) {
      await waitFor(async () => {
        await expect(control).toHaveAttribute('aria-invalid', 'true');
      });

      const describedBy = (
        control.getAttribute('aria-describedby') ?? ''
      ).split(' ');
      const alertIds = canvas.getAllByRole('alert').map((alert) => alert.id);

      await expect(describedBy.some((id) => alertIds.includes(id))).toBe(true);
    }

    await expect(
      canvas.getByRole('textbox', {name: i18next.t('name')})
    ).toBeRequired();
    await expect(canvas.getByRole('radiogroup', {name: 'Size'})).toBeRequired();

    for (const checkbox of getColorCheckboxes(canvasElement)) {
      await expect(checkbox).not.toBeRequired();
    }

    await expect(
      canvas.getByRole('group', {name: 'Favorite colors'})
    ).toBeVisible();
    await expect(canvas.getByRole('radiogroup', {name: 'Size'})).toBeVisible();
  }
);

Default.test('describes each group by its hint', async ({canvas}) => {
  await expect(
    canvas.getByRole('group', {name: 'Favorite colors'})
  ).toHaveAccessibleDescription('Pick at least one');
  await expect(
    canvas.getByRole('radiogroup', {name: 'Size'})
  ).toHaveAccessibleDescription('Sizes run small');
});

EmptySubmit.test(
  'describes the radio group by its hint and its error',
  async ({canvas}) => {
    await waitFor(async () => {
      await expect(
        canvas.getByRole('radiogroup', {name: 'Size'})
      ).toHaveAccessibleDescription(/^Sizes run small .+/);
    });
  }
);

Default.test('adds a guest row', async ({canvas, userEvent}) => {
  await userEvent.click(canvas.getByRole('button', {name: 'Add guest'}));

  await expect(
    await canvas.findByRole('textbox', {name: 'Guest 1'})
  ).toBeVisible();
});

Default.test(
  "keeps the second guest's name when the first is removed",
  async ({canvas, userEvent}) => {
    const addButton = canvas.getByRole('button', {name: 'Add guest'});

    await userEvent.click(addButton);
    await userEvent.type(
      await canvas.findByRole('textbox', {name: 'Guest 1'}),
      'Ada'
    );
    await userEvent.click(addButton);
    await userEvent.type(
      await canvas.findByRole('textbox', {name: 'Guest 2'}),
      'Grace'
    );
    await userEvent.click(canvas.getByRole('button', {name: 'Remove guest 1'}));

    await waitFor(async () => {
      await expect(
        canvas.queryByRole('textbox', {name: 'Guest 2'})
      ).not.toBeInTheDocument();
    });
    await expect(canvas.getByRole('textbox', {name: 'Guest 1'})).toHaveValue(
      'Grace'
    );
  }
);

Default.test(
  'moves focus to Add guest when a guest is removed by keyboard',
  async ({canvas, userEvent}) => {
    const addButton = canvas.getByRole('button', {name: 'Add guest'});

    await userEvent.click(addButton);

    const removeButton = await canvas.findByRole('button', {
      name: 'Remove guest 1',
    });

    removeButton.focus();
    await userEvent.keyboard('{Enter}');

    await waitFor(async () => {
      await expect(
        canvas.queryByRole('textbox', {name: 'Guest 1'})
      ).not.toBeInTheDocument();
    });
    await expect(addButton).toHaveFocus();
  }
);

Default.test(
  'submits on Enter instead of adding a guest',
  async ({args, canvas, userEvent}) => {
    await userEvent.click(canvas.getByText('Blue'));
    await userEvent.click(canvas.getByText('Medium'));
    await userEvent.type(
      canvas.getByRole('textbox', {name: i18next.t('name')}),
      'Ada{Enter}'
    );

    await waitFor(async () => {
      await expect(args.onSubmit).toHaveBeenCalledOnce();
    });
    await expect(
      canvas.queryByRole('textbox', {name: 'Guest 1'})
    ).not.toBeInTheDocument();
  }
);

Default.test(
  'submits on Enter instead of removing a guest',
  async ({args, canvas, userEvent}) => {
    await userEvent.click(canvas.getByText('Blue'));
    await userEvent.click(canvas.getByText('Medium'));
    await userEvent.click(canvas.getByRole('button', {name: 'Add guest'}));
    await userEvent.type(
      await canvas.findByRole('textbox', {name: 'Guest 1'}),
      'Grace'
    );
    await userEvent.type(
      canvas.getByRole('textbox', {name: i18next.t('name')}),
      'Ada{Enter}'
    );

    await waitFor(async () => {
      await expect(args.onSubmit).toHaveBeenCalledWith(
        expect.arrayContaining([['guests[0].name', 'Grace']])
      );
    });
  }
);

// The submit button animates its opacity when its disabled state flips, and a
// scan taken mid-animation reads blended colors, so the play waits for the
// settled value.
const waitForSettledOpacity = async (button: HTMLElement, opacity: string) => {
  await waitFor(() => {
    if (getComputedStyle(button).opacity !== opacity) {
      throw new Error(`Submit button opacity has not settled to ${opacity}`);
    }
  });
};

let releaseAction: (() => void) | undefined;

export const FilledSubmit = meta.story({
  args: {
    holdAction: async () =>
      new Promise<void>((resolve) => {
        releaseAction = resolve;
      }),
  },
  play: async ({canvas, userEvent}) => {
    await userEvent.type(
      canvas.getByRole('textbox', {name: i18next.t('name')}),
      'Ada'
    );
    await userEvent.type(
      canvas.getByRole('textbox', {name: i18next.t('email')}),
      'ada@example.com'
    );
    await userEvent.type(
      canvas.getByLabelText(i18next.t('password')),
      'Secret123!'
    );
    await userEvent.type(canvas.getByRole('textbox', {name: 'Bio'}), 'Hello');
    await userEvent.selectOptions(
      canvas.getByRole('combobox', {name: 'Country'}),
      'jp'
    );
    await userEvent.click(canvas.getByText('I accept the terms'));
    await userEvent.click(canvas.getByText('Blue'));
    await userEvent.click(canvas.getByText('Red'));
    await userEvent.click(canvas.getByText('Medium'));
    await userEvent.click(canvas.getByRole('button', {name: 'Add guest'}));
    await userEvent.type(
      await canvas.findByRole('textbox', {name: 'Guest 1'}),
      'Grace'
    );
    await userEvent.click(
      canvas.getByRole('button', {name: i18next.t('form.submit')})
    );

    // The action is held, so the pending render is observable before the action
    // settles; release it only after that render committed, then wait for the
    // button to settle back to Submit.
    await canvas.findByRole('button', {name: i18next.t('form.submitting')});
    releaseAction?.();
    await waitForSettledOpacity(
      await canvas.findByRole('button', {name: i18next.t('form.submit')}),
      '1'
    );
  },
});

FilledSubmit.test('posts every filled entry', async ({args}) => {
  await waitFor(async () => {
    await expect(args.onSubmit).toHaveBeenCalledWith([
      ['name', 'Ada'],
      ['email', 'ada@example.com'],
      ['password', 'Secret123!'],
      ['bio', 'Hello'],
      ['country', 'jp'],
      ['terms', 'on'],
      ['colors', 'red'],
      ['colors', 'blue'],
      ['size', 'md'],
      ['guests[0].name', 'Grace'],
    ]);
  });
});

export const ServerError = meta.story({
  args: {serverEmailError: 'That email is already taken'},
  play: async ({canvas, userEvent}) => {
    await userEvent.type(
      canvas.getByRole('textbox', {name: i18next.t('name')}),
      'Ada'
    );
    await userEvent.click(canvas.getByText('Blue'));
    await userEvent.click(canvas.getByText('Medium'));
    await userEvent.click(
      canvas.getByRole('button', {name: i18next.t('form.submit')})
    );
    await canvas.findByRole('alert');
    await waitForSettledOpacity(
      await canvas.findByRole('button', {name: i18next.t('form.submit')}),
      '1'
    );
  },
});

ServerError.test(
  'shows an error only the server knows on its field',
  async ({canvas}) => {
    await expect(
      canvas.getByRole('textbox', {name: i18next.t('email')})
    ).toHaveAccessibleDescription('That email is already taken');
  }
);

export const SubmittingState = meta.story({
  args: {isActionHeld: true},
  play: async ({canvas, userEvent}) => {
    await userEvent.type(
      canvas.getByRole('textbox', {name: i18next.t('name')}),
      'Ada'
    );
    await userEvent.click(canvas.getByText('Blue'));
    await userEvent.click(canvas.getByText('Medium'));
    await userEvent.click(
      canvas.getByRole('button', {name: i18next.t('form.submit')})
    );

    const button = await canvas.findByRole('button', {
      name: i18next.t('form.submitting'),
    });

    await waitForSettledOpacity(button, '0.5');
  },
});

SubmittingState.test(
  'disables the pending submit button and hides the spinner status',
  async ({canvas}) => {
    const button = await canvas.findByRole('button', {
      name: i18next.t('form.submitting'),
    });

    await expect(button).toBeDisabled();
    await expect(canvas.getByRole('status', {hidden: true})).toHaveAttribute(
      'aria-hidden',
      'true'
    );
  }
);
