import {within} from 'storybook/test';
import preview from '#.storybook/preview';
import {toast, Toaster} from '~/components/ui/toast';

// The global ToastDecorator already renders the Toaster, so each story fires a
// toast through the ui toast manager rather than mounting a second, empty
// Toaster. The per-type toasts the app sends live in the Utils/Notify stories;
// these cover the manager calls notify does not wrap.
const meta = preview.meta({
  component: Toaster,
  parameters: {
    storyScan: {rendersToast: true},
    wrap: 'p-4',
  },
  render: () => <div />,
  title: 'Components/Ui/Toast',
});

// A play only puts the toast on screen so the snapshot shows it; the toast
// renders in a portal on the document body, outside the canvas element.
const findToast = async (canvasElement: HTMLElement, text: string) =>
  within(canvasElement.ownerDocument.body).findByText(text);

export const Default = meta.story({
  play: async ({canvasElement}) => {
    toast.add({
      description: 'Monday, January 3rd at 6:00pm',
      title: 'Event created',
    });

    await findToast(canvasElement, 'Event created');
  },
});

export const WithAction = meta.story({
  play: async ({canvasElement}) => {
    toast.add({
      actionProps: {children: 'Undo', onClick: () => {}},
      title: 'Message archived',
    });

    await findToast(canvasElement, 'Message archived');
  },
});
