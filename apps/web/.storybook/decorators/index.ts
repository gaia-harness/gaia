import ThemeDecorator from './theme-decorator';
import ToastDecorator from './toast-decorator';
import WrapDecorator from './wrap-decorator';

// Innermost to outermost.
export const decorators = [WrapDecorator, ThemeDecorator, ToastDecorator];
